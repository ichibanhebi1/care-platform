# backend/app/api/v1/platform.py
# Symphony (care-platform) - Platform Console, SOX Support Access Requests (Step 8D-A)

import logging
import secrets
import string
from datetime import datetime, timedelta, timezone
from typing import List, Optional
from uuid import UUID, uuid4

logger = logging.getLogger(__name__)

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel
from sqlalchemy import select, func, and_, or_, text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.rbac import (
    AuthContext,
    compute_effective_platform_permissions,
    get_current_context,
    require_any_role,
)
from backend.app.db.session import get_db, apply_audit_context
from backend.app.config import settings
from backend.app.core.security import (
    hash_password,
    verify_password,
    create_access_token,
    create_refresh_token,
    decode_token,
)
from backend.app.models import User, Organization, Facility, SecurityPolicy, UserFacilityRole
from backend.app.models.core_auth import Session as AuthSession
from backend.app.models.core_audit import LedgerEntry
from backend.app.schemas.platform import (
    PlatformOrganizationRead,
    PlatformOrganizationCreate,
    StandaloneCommunityCreate,
    StandaloneCommunityRead,
    PlatformStaffRead,
    PlatformStaffCreate,
    PlatformStaffScopeUpdate,
    SupportAccessRequestRead,
    SupportAccessRequestCreate,
    SupportAccessRequestReview,
    EnterOrgResponse,
    PlatformTodaySummaryRead,
    PlatformTodayZeroFacilityOrg,
    SecurityPolicyRead,
    SecurityPolicyUpdate,
    UserWithGeo,
    UserGeoPolicy,
    StaffProfileUpdate,
    StaffPasswordResetResponse,
    StaffStatusUpdate,
    UserSecurityUpdate,
)

router = APIRouter(prefix="/api/v1/platform", tags=["platform"])

SYMPHONY_ROOT_ORG_ID = UUID("00000000-0000-0000-0000-000000000001")
PLATFORM_SUPER_ADMIN_ROLES = ["super_admin", "platform_super_admin"]
PLATFORM_STAFF_ROLES = PLATFORM_SUPER_ADMIN_ROLES + ["platform_impl", "platform_support"]


def _require_platform_super_admin(ctx: AuthContext):
    if not ctx.user.is_platform_staff or ctx.user.platform_role != "platform_super_admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="platform_super_admin required",
        )


def _require_platform_staff(ctx: AuthContext):
    if not ctx.user.is_platform_staff:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="platform staff required",
        )


# ---------------------------------------------------------------------------
# Platform Organizations
# ---------------------------------------------------------------------------
@router.get("/organizations", response_model=List[PlatformOrganizationRead])
async def list_platform_organizations(
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """List all customer corporations (platform_super_admin only)."""
    _require_platform_super_admin(ctx)
    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(ctx.org_id),
        facility_id=str(ctx.facility_id) if ctx.facility_id else None,
        source_channel=ctx.source_channel,
    ):
        result = await db.execute(
            select(Organization)
            .where(
                Organization.org_type != "platform",
                Organization.id != SYMPHONY_ROOT_ORG_ID,
                Organization.is_corporation == True,  # noqa: E712
                Organization.is_active == True,  # noqa: E712
            )
            .order_by(Organization.name)
        )
        orgs = [
            o
            for o in result.scalars().all()
            if getattr(o, "org_type", None) != "platform"
            and getattr(o, "id", None) != SYMPHONY_ROOT_ORG_ID
            and bool(getattr(o, "is_corporation", True))
            and bool(getattr(o, "is_active", True))
        ]

        # Batch-load active facility counts per org (safe in unit test mocks)
        fac_counts: dict[UUID, int] = {}
        if orgs:
            try:
                cnt_res = await db.execute(
                    text(
                        """
                        SELECT org_id, COUNT(*)
                        FROM core_org.facilities
                        WHERE is_active = TRUE
                        GROUP BY org_id
                        """
                    )
                )
                for row in cnt_res.all():
                    if row and len(row) >= 2 and row[0] is not None:
                        fac_counts[UUID(str(row[0]))] = int(row[1] or 0)
            except Exception:
                fac_counts = {}

        # Build response with support access info for each org
        org_reads = []
        for org in orgs:
            # Determine if current platform user has active support access
            has_active = False
            grant_expires = None
            if ctx.user.is_platform_staff and ctx.user.platform_role == "platform_super_admin":
                # Super admin always has access when gate is off; check grants when on
                if not org.sox_access_gate_enabled:
                    has_active = True
                else:
                    grant_result = await db.execute(
                        text("""
                            SELECT expires_at FROM core_platform.support_access_requests
                            WHERE platform_user_id = :uid
                              AND target_org_id = :oid
                              AND status = 'approved'
                              AND expires_at > now()
                            ORDER BY expires_at DESC LIMIT 1
                        """),
                        {"uid": ctx.user_id, "oid": org.id},
                    )
                    grant_row = grant_result.first()
                    if grant_row:
                        has_active = True
                        grant_expires = grant_row[0]
            org_reads.append(PlatformOrganizationRead(
                id=org.id,
                name=org.name,
                legal_name=org.legal_name,
                org_type=org.org_type,
                is_corporation=bool(getattr(org, "is_corporation", True)),
                account_number=org.account_number,
                corp_code=getattr(org, "corp_code", None) or org.account_number,
                facility_count=fac_counts.get(org.id, 0),
                sox_access_gate_enabled=org.sox_access_gate_enabled,
                sox_max_grant_days=org.sox_max_grant_days,
                is_active=org.is_active,
                created_at=org.created_at,
                has_active_support_access=has_active,
                active_grant_expires_at=grant_expires,
            ))
        return org_reads


@router.post("/organizations", response_model=PlatformOrganizationRead, status_code=status.HTTP_201_CREATED)
async def create_platform_organization(
    org_data: PlatformOrganizationCreate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Onboard a brand-new customer corporation (platform_super_admin only).

    Initial property and initial Corporate Admin are both optional so Symphony
    staff can create a bare Corporation (CORP ID) with 0 communities and add
    or attach communities later.
    """
    _require_platform_super_admin(ctx)

    if (org_data.org_type or "").strip().lower() == "platform":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Symphony Sanctuary (SYM-00000) is the permanent platform root organization and cannot be duplicated.",
        )

    new_org_id = uuid4()
    property_name = (org_data.property_name or "").strip()
    admin_email = (org_data.admin_email or "").strip()
    admin_password = org_data.admin_password or ""
    created_fac_id: Optional[UUID] = None
    now = datetime.now(timezone.utc)

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(ctx.org_id),
        facility_id=str(ctx.facility_id) if ctx.facility_id else None,
        source_channel=ctx.source_channel,
    ):
        corp_code: Optional[str] = None
        try:
            seq_res = await db.execute(text("SELECT 'CORP-' || nextval('core_org.corp_code_seq')"))
            seq_val = seq_res.scalar()
            if seq_val:
                corp_code = str(seq_val)
        except Exception:
            corp_code = f"CORP-{str(new_org_id.int)[:5]}"

        # Create corporation (is_corporation = True)
        new_org = Organization(
            id=new_org_id,
            name=org_data.name.strip(),
            legal_name=(org_data.legal_name or "").strip() or None,
            ein=org_data.ein,
            address_line1=org_data.address_line1,
            city=org_data.city,
            state=org_data.state,
            zip_code=org_data.zip_code,
            phone=org_data.phone,
            email=org_data.email,
            timezone=org_data.timezone,
            is_active=True,
            is_corporation=True,
            org_type=org_data.org_type,
            corp_code=corp_code,
            created_at=now,
            updated_at=now,
        )
        db.add(new_org)
        await db.flush()

        # Optional initial property/facility
        if property_name:
            created_fac_id = uuid4()
            fac_code: Optional[str] = None
            try:
                fseq_res = await db.execute(text("SELECT 'FAC-' || nextval('core_org.fac_code_seq')"))
                fseq_val = fseq_res.scalar()
                if fseq_val:
                    fac_code = str(fseq_val)
            except Exception:
                fac_code = f"FAC-{str(created_fac_id.int)[:5]}"

            if org_data.clinical_enabled is not None:
                clinical_enabled = org_data.clinical_enabled
            else:
                clinical_enabled = org_data.property_type not in (
                    "independent_living",
                    "multifamily",
                    "residential_portfolio",
                )
            if org_data.org_type == "property_management":
                clinical_enabled = False

            new_fac = Facility(
                id=created_fac_id,
                org_id=new_org_id,
                name=property_name,
                fac_code=fac_code,
                property_type=org_data.property_type,
                clinical_enabled=clinical_enabled,
                address_line1=org_data.address_line1,
                city=org_data.city,
                state=org_data.state,
                zip_code=org_data.zip_code,
                phone=org_data.phone,
                email=org_data.email,
                timezone=org_data.timezone,
                is_active=True,
            )
            db.add(new_fac)
            await db.flush()

        # Optional initial org_admin user
        if admin_email and admin_password:
            new_admin_id = uuid4()
            password_hash = hash_password(admin_password)
            new_admin = User(
                id=new_admin_id,
                org_id=new_org_id,
                email=admin_email,
                password_hash=password_hash,
                full_name=(org_data.admin_full_name or "").strip() or "Corporate Administrator",
                phone=org_data.admin_phone,
                is_active=True,
                mfa_enabled=False,
                pin_hash=None,
            )
            db.add(new_admin)
            await db.flush()

            # Only seed user_facility_roles when an initial facility was created
            if created_fac_id is not None:
                await db.execute(
                    text("""
                        INSERT INTO core_auth.user_facility_roles (id, user_id, facility_id, role, granted_by, granted_at, is_active, created_at, updated_at)
                        VALUES (:id, :uid, :fid, 'org_admin'::role_key, :gby, now(), TRUE, now(), now())
                    """),
                    {"id": uuid4(), "uid": new_admin_id, "fid": created_fac_id, "gby": ctx.user_id},
                )
                await db.flush()

        # Seed default security policy for new org
        sec_policy = SecurityPolicy(org_id=new_org_id)
        db.add(sec_policy)

        await db.commit()
        try:
            await db.refresh(new_org)
        except Exception:
            pass

    return PlatformOrganizationRead(
        id=new_org.id,
        name=new_org.name,
        legal_name=new_org.legal_name,
        org_type=new_org.org_type,
        is_corporation=bool(getattr(new_org, "is_corporation", True)),
        account_number=getattr(new_org, "account_number", None),
        corp_code=getattr(new_org, "corp_code", None) or corp_code,
        facility_count=1 if created_fac_id is not None else 0,
        sox_access_gate_enabled=bool(getattr(new_org, "sox_access_gate_enabled", False)),
        sox_max_grant_days=int(getattr(new_org, "sox_max_grant_days", 180) or 180),
        is_active=bool(getattr(new_org, "is_active", True)),
        created_at=getattr(new_org, "created_at", None) or now,
    )


# ---------------------------------------------------------------------------
# Standalone ("Mom & Pop") Communities (FAC ID without CORP ID)
# ---------------------------------------------------------------------------
RESIDENTIAL_PROPERTY_TYPES = {"independent_living", "multifamily", "residential_portfolio"}


@router.get("/communities", response_model=List[StandaloneCommunityRead])
async def list_platform_communities(
    scope: str = Query(default="standalone", description="'standalone' (default) or 'all'"),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """List standalone ('mom & pop') communities without a CORP ID (or all active communities with ?scope=all)."""
    _require_platform_staff(ctx)
    scope_norm = (scope if isinstance(scope, str) else "standalone").strip().lower()
    if scope_norm not in ("standalone", "all"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="scope must be 'standalone' or 'all'",
        )

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(ctx.org_id),
        facility_id=str(ctx.facility_id) if ctx.facility_id else None,
        source_channel=ctx.source_channel,
    ):
        where_clause = """
            o.org_type <> 'platform'
            AND o.id <> :root_org_id
            AND o.is_active = TRUE
            AND f.is_active = TRUE
        """
        if scope_norm == "standalone":
            where_clause += " AND o.is_corporation = FALSE"

        res = await db.execute(
            text(
                f"""
                SELECT f.id, f.fac_code, f.name, f.property_type, f.clinical_enabled,
                       o.id AS org_id, o.name AS org_name, o.org_type, o.corp_code,
                       o.is_corporation, f.address_line1, f.city, f.state, f.zip_code,
                       f.timezone, o.sox_access_gate_enabled, f.is_active, f.created_at
                FROM core_org.facilities f
                JOIN core_org.organizations o ON o.id = f.org_id
                WHERE {where_clause}
                ORDER BY f.name ASC
                """
            ),
            {"root_org_id": SYMPHONY_ROOT_ORG_ID},
        )
        rows = res.all()
        communities: list[StandaloneCommunityRead] = []
        for r in rows:
            is_corp = bool(r[9])
            sox_gate = bool(r[15])
            has_active = not sox_gate
            if sox_gate and ctx.user.is_platform_staff:
                grant_res = await db.execute(
                    text(
                        """
                        SELECT 1 FROM core_platform.support_access_requests
                        WHERE platform_user_id = :uid
                          AND target_org_id = :oid
                          AND status = 'approved'
                          AND expires_at > now()
                        LIMIT 1
                        """
                    ),
                    {"uid": ctx.user_id, "oid": r[5]},
                )
                has_active = bool(grant_res.first())

            communities.append(
                StandaloneCommunityRead(
                    facility_id=UUID(str(r[0])),
                    fac_code=r[1],
                    name=r[2],
                    property_type=r[3] or "assisted_living",
                    clinical_enabled=bool(r[4]),
                    org_id=UUID(str(r[5])),
                    org_name=r[6],
                    org_type=r[7] or "senior_living",
                    corp_code=r[8] if is_corp else None,
                    is_corporation=is_corp,
                    address_line1=r[10],
                    city=r[11],
                    state=r[12],
                    zip_code=r[13],
                    timezone=r[14] or "America/Denver",
                    sox_access_gate_enabled=sox_gate,
                    has_active_support_access=has_active,
                    is_active=bool(r[16]),
                    created_at=r[17],
                )
            )
        return communities


@router.post("/communities", response_model=StandaloneCommunityRead, status_code=status.HTTP_201_CREATED)
@router.post("/standalone-communities", response_model=StandaloneCommunityRead, status_code=status.HTTP_201_CREATED)
async def create_standalone_community(
    payload: StandaloneCommunityCreate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Create a standalone ('mom & pop') Community (FAC ID) without requiring a CORP ID.

    Backed by an internal is_corporation = FALSE, corp_code = NULL tenant row in
    core_org.organizations so RLS, security policies, and staff isolation work seamlessly.
    """
    if not ctx.user.is_platform_staff or ctx.user.platform_role not in (
        "platform_super_admin",
        "platform_impl",
        "super_admin",
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="platform_super_admin or platform_impl required",
        )

    prop_type = (payload.property_type or "assisted_living").strip().lower()
    if payload.org_type and payload.org_type.strip().lower() != "platform":
        resolved_org_type = payload.org_type.strip().lower()
    elif prop_type in ("multifamily", "residential_portfolio"):
        resolved_org_type = "property_management"
    else:
        resolved_org_type = "senior_living"

    clinical_enabled = prop_type not in RESIDENTIAL_PROPERTY_TYPES and resolved_org_type != "property_management"

    new_org_id = uuid4()
    new_fac_id = uuid4()
    now = datetime.now(timezone.utc)
    clean_name = payload.name.strip()

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(ctx.org_id),
        facility_id=str(ctx.facility_id) if ctx.facility_id else None,
        source_channel=ctx.source_channel,
    ):
        fac_code: Optional[str] = None
        try:
            seq_res = await db.execute(text("SELECT 'FAC-' || nextval('core_org.fac_code_seq')"))
            seq_val = seq_res.scalar()
            if seq_val:
                fac_code = str(seq_val)
        except Exception:
            fac_code = f"FAC-{str(new_fac_id.int)[:5]}"

        backing_org = Organization(
            id=new_org_id,
            name=clean_name,
            legal_name=clean_name,
            address_line1=payload.address_line1,
            city=payload.city,
            state=payload.state,
            zip_code=payload.zip_code,
            phone=payload.phone,
            email=payload.email,
            timezone=payload.timezone,
            is_active=True,
            is_corporation=False,
            org_type=resolved_org_type,
            corp_code=None,
            created_at=now,
            updated_at=now,
        )
        db.add(backing_org)
        await db.flush()

        new_fac = Facility(
            id=new_fac_id,
            org_id=new_org_id,
            name=clean_name,
            fac_code=fac_code,
            property_type=prop_type,
            clinical_enabled=clinical_enabled,
            address_line1=payload.address_line1,
            city=payload.city,
            state=payload.state,
            zip_code=payload.zip_code,
            phone=payload.phone,
            email=payload.email,
            timezone=payload.timezone,
            is_active=True,
            created_at=now,
            updated_at=now,
        )
        db.add(new_fac)
        await db.flush()

        admin_email = (payload.admin_email or "").strip()
        admin_password = payload.admin_password or ""
        if admin_email and admin_password:
            new_admin_id = uuid4()
            new_admin = User(
                id=new_admin_id,
                org_id=new_org_id,
                email=admin_email,
                password_hash=hash_password(admin_password),
                full_name=(payload.admin_full_name or "").strip() or "Community Administrator",
                phone=payload.admin_phone,
                is_active=True,
                mfa_enabled=False,
                pin_hash=None,
            )
            db.add(new_admin)
            await db.flush()

            await db.execute(
                text("""
                    INSERT INTO core_auth.user_facility_roles (id, user_id, facility_id, role, granted_by, granted_at, is_active, created_at, updated_at)
                    VALUES (:id, :uid, :fid, 'facility_admin'::role_key, :gby, now(), TRUE, now(), now())
                """),
                {"id": uuid4(), "uid": new_admin_id, "fid": new_fac_id, "gby": ctx.user_id},
            )
            await db.flush()

        db.add(SecurityPolicy(org_id=new_org_id))
        db.add(
            LedgerEntry(
                event_type="standalone_community_created",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=new_org_id,
                facility_id=new_fac_id,
                source_channel=ctx.source_channel,
                table_name="core_org.facilities",
                record_id=new_fac_id,
                operation="INSERT",
                new_values={
                    "facility_id": str(new_fac_id),
                    "fac_code": fac_code,
                    "name": clean_name,
                    "property_type": prop_type,
                    "org_id": str(new_org_id),
                    "is_corporation": False,
                },
            )
        )
        await db.commit()

    return StandaloneCommunityRead(
        facility_id=new_fac_id,
        fac_code=fac_code,
        name=clean_name,
        property_type=prop_type,
        clinical_enabled=clinical_enabled,
        org_id=new_org_id,
        org_name=clean_name,
        org_type=resolved_org_type,
        corp_code=None,
        is_corporation=False,
        address_line1=payload.address_line1,
        city=payload.city,
        state=payload.state,
        zip_code=payload.zip_code,
        timezone=payload.timezone,
        sox_access_gate_enabled=False,
        has_active_support_access=True,
        is_active=True,
        created_at=now,
    )


# ---------------------------------------------------------------------------
# Platform Staff
# ---------------------------------------------------------------------------
@router.get("/staff", response_model=List[PlatformStaffRead])
async def list_platform_staff(
    include_inactive: bool = Query(default=False, description="Include deactivated Symphony platform staff"),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """List internal Symphony employees (platform_super_admin only). Active-only by default."""
    _require_platform_super_admin(ctx)
    show_inactive = include_inactive if isinstance(include_inactive, bool) else False
    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(ctx.org_id),
        facility_id=str(ctx.facility_id) if ctx.facility_id else None,
        source_channel=ctx.source_channel,
    ):
        stmt = select(User).where(User.is_platform_staff == True)  # noqa: E712
        if not show_inactive:
            stmt = stmt.where(User.is_active == True)  # noqa: E712
        result = await db.execute(stmt.order_by(User.email))
        users = [
            u
            for u in result.scalars().all()
            if show_inactive or bool(getattr(u, "is_active", True))
        ]

        staff = []
        for u in users:
            # Get scope orgs (pass bind params to db.execute, never as 2nd arg to .where())
            scope_result = await db.execute(
                text(
                    "SELECT target_org_id FROM core_platform.platform_staff_scopes "
                    "WHERE platform_user_id = :uid"
                ),
                {"uid": u.id},
            )
            scopes = [UUID(str(row[0])) for row in scope_result.all() if row[0] is not None]
            staff.append(PlatformStaffRead(
                id=u.id,
                email=u.email,
                full_name=u.full_name,
                is_active=u.is_active,
                is_platform_staff=u.is_platform_staff,
                platform_role=u.platform_role,
                org_id=u.org_id,
                scopes=scopes,
            ))
        return staff


@router.post("/staff", response_model=PlatformStaffRead, status_code=status.HTTP_201_CREATED)
async def create_platform_staff(
    staff_data: PlatformStaffCreate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Create internal Symphony employee (platform_super_admin only)."""
    _require_platform_super_admin(ctx)

    new_id = uuid4()
    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(ctx.org_id),
        facility_id=str(ctx.facility_id) if ctx.facility_id else None,
        source_channel=ctx.source_channel,
    ):
        # Check email unique
        existing = await db.execute(select(User).where(User.email == staff_data.email))
        if existing.scalar_one_or_none():
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"User with email '{staff_data.email}' already exists",
            )

        password_hash = hash_password(staff_data.password)
        new_user = User(
            id=new_id,
            org_id=ctx.org_id,
            email=staff_data.email,
            password_hash=password_hash,
            full_name=staff_data.full_name,
            phone=staff_data.phone,
            is_active=True,
            mfa_enabled=False,
            is_platform_staff=True,
            platform_role=staff_data.platform_role,
            geo_restriction_enabled=False,
            geo_allow_private_lan=True,
        )
        db.add(new_user)
        await db.flush()

        # Assign scopes
        for org_id in staff_data.scope_org_ids:
            scope = text("""
                INSERT INTO core_platform.platform_staff_scopes (platform_user_id, target_org_id, granted_by)
                VALUES (:uid, :oid, :gid)
                ON CONFLICT (platform_user_id, target_org_id) DO NOTHING
            """)
            await db.execute(scope, {"uid": new_id, "oid": org_id, "gid": ctx.user_id})

        await db.commit()

    scopes = list(staff_data.scope_org_ids)
    return PlatformStaffRead(
        id=new_user.id,
        email=new_user.email,
        full_name=new_user.full_name,
        is_active=new_user.is_active,
        is_platform_staff=new_user.is_platform_staff,
        platform_role=new_user.platform_role,
        org_id=new_user.org_id,
        scopes=scopes,
    )


class PlatformStaffUpdate(BaseModel):
    full_name: Optional[str] = None
    platform_role: Optional[str] = None
    platform_scope_profile: Optional[str] = None
    is_active: Optional[bool] = None


@router.patch("/staff/{user_id}", response_model=PlatformStaffRead)
async def update_platform_staff(
    user_id: UUID,
    update_data: PlatformStaffUpdate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Update a Symphony platform employee's role, scope profile, or active status."""
    _require_platform_super_admin(ctx)

    if update_data.platform_role is not None and update_data.platform_role not in (
        "platform_super_admin",
        "platform_impl",
        "platform_support",
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid platform_role",
        )

    if update_data.platform_scope_profile is not None and update_data.platform_scope_profile not in (
        "full",
        "clinical_only",
        "property_only",
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid platform_scope_profile",
        )

    if update_data.platform_role is not None and str(user_id) == str(ctx.user_id):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="SOX segregation of duties: cannot modify your own platform role",
        )

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(ctx.org_id),
        facility_id=str(ctx.facility_id) if ctx.facility_id else None,
        source_channel=ctx.source_channel,
    ):
        user_result = await db.execute(select(User).where(User.id == user_id))
        user = user_result.scalar_one_or_none()
        if not user or not user.is_platform_staff:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Platform staff user not found",
            )

        if update_data.full_name is not None:
            user.full_name = update_data.full_name.strip()
        if update_data.platform_role is not None:
            user.platform_role = update_data.platform_role
        if update_data.platform_scope_profile is not None:
            user.platform_scope_profile = update_data.platform_scope_profile
        if update_data.is_active is not None:
            user.is_active = update_data.is_active
        user.updated_at = datetime.now(timezone.utc)

        await db.commit()
        await db.refresh(user)

        scope_result = await db.execute(
            text("SELECT target_org_id FROM core_platform.platform_staff_scopes WHERE platform_user_id = :uid"),
            {"uid": user.id},
        )
        scopes = [row[0] for row in scope_result.all()]

    return PlatformStaffRead(
        id=user.id,
        email=user.email,
        full_name=user.full_name,
        is_active=user.is_active,
        is_platform_staff=user.is_platform_staff,
        platform_role=user.platform_role,
        org_id=user.org_id,
        scopes=scopes,
    )


@router.put("/staff/{user_id}/scopes", response_model=PlatformStaffRead)
async def update_platform_staff_scopes(
    user_id: UUID,
    scope_data: PlatformStaffScopeUpdate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Assign which customer corporations a Symphony employee can support."""
    _require_platform_super_admin(ctx)

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(ctx.org_id),
        facility_id=str(ctx.facility_id) if ctx.facility_id else None,
        source_channel=ctx.source_channel,
    ):
        user_result = await db.execute(select(User).where(User.id == user_id))
        user = user_result.scalar_one_or_none()
        if not user or not user.is_platform_staff:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Platform staff user not found",
            )

        # Remove old scopes
        await db.execute(
            text("DELETE FROM core_platform.platform_staff_scopes WHERE platform_user_id = :uid"),
            {"uid": user_id},
        )

        # Add new scopes
        for org_id in scope_data.scope_org_ids:
            await db.execute(
                text("""
                    INSERT INTO core_platform.platform_staff_scopes (platform_user_id, target_org_id, granted_by)
                    VALUES (:uid, :oid, :gid)
                    ON CONFLICT (platform_user_id, target_org_id) DO NOTHING
                """),
                {"uid": user_id, "oid": org_id, "gid": ctx.user_id},
            )

        await db.commit()

    return PlatformStaffRead(
        id=user.id,
        email=user.email,
        full_name=user.full_name,
        is_active=user.is_active,
        is_platform_staff=user.is_platform_staff,
        platform_role=user.platform_role,
        org_id=user.org_id,
        scopes=list(scope_data.scope_org_ids),
    )


# ---------------------------------------------------------------------------
# SOX Support Access Requests
# ---------------------------------------------------------------------------
@router.post("/support-requests", response_model=SupportAccessRequestRead, status_code=status.HTTP_201_CREATED)
async def create_support_access_request(
    req: SupportAccessRequestCreate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Symphony employee requests time-bound SOX access to a scoped customer corp."""
    _require_platform_staff(ctx)

    new_id = uuid4()

    # Compute duration in hours from flexible window (Step 8F-A)
    duration_hours = req.duration_hours
    if req.duration_value is not None:
        multipliers = {"hours": 1, "days": 24, "weeks": 168, "months": 720}
        mult = multipliers.get(req.duration_unit, 1)
        duration_hours = req.duration_value * mult

    expires_at = datetime.now(timezone.utc) + timedelta(hours=duration_hours)

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(ctx.org_id),
        facility_id=str(ctx.facility_id) if ctx.facility_id else None,
        source_channel=ctx.source_channel,
    ):
        # Verify the platform user has scope to this target org.
        # Platform super admins have global access to all orgs (present and
        # future) without requiring a manual platform_staff_scopes row per org.
        is_platform_super = (
            ctx.user.is_platform_staff and ctx.user.platform_role == "platform_super_admin"
        )
        if not is_platform_super:
            scope_result = await db.execute(
                text("""
                    SELECT 1 FROM core_platform.platform_staff_scopes
                    WHERE platform_user_id = :uid AND target_org_id = :oid
                """),
                {"uid": ctx.user_id, "oid": req.target_org_id},
            )
            if not scope_result.first():
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Not scoped to support this organization",
                )

        # Get target org (and its sox_max_grant_days for validation)
        org_result = await db.execute(select(Organization).where(Organization.id == req.target_org_id))
        target_org = org_result.scalar_one_or_none()
        if not target_org:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Target organization not found",
            )

        # Enforce <= org.sox_max_grant_days (up to 6 months / 180 days)
        max_days = target_org.sox_max_grant_days or 180
        max_hours = max_days * 24
        if duration_hours > max_hours:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Duration {duration_hours}h exceeds org max grant of {max_hours}h ({max_days} days)",
            )

        new_req = text("""
            INSERT INTO core_platform.support_access_requests
            (id, platform_user_id, target_org_id, reason, duration_hours, status, expires_at)
            VALUES (:id, :uid, :oid, :reason, :hours, 'pending', :expires)
            RETURNING id, platform_user_id, target_org_id, reason, duration_hours, status, expires_at, created_at
        """)
        result = await db.execute(new_req, {
            "id": new_id,
            "uid": ctx.user_id,
            "oid": req.target_org_id,
            "reason": req.reason,
            "hours": duration_hours,
            "expires": expires_at,
        })
        row = result.first()
        await db.commit()

    return SupportAccessRequestRead(
        id=row[0],
        platform_user_id=row[1],
        platform_user_email=ctx.user.email if hasattr(ctx, 'user') else "",
        target_org_id=row[2],
        target_org_name=target_org.name,
        reason=row[3],
        duration_hours=row[4],
        status=row[5],
        reviewed_by=None,
        reviewed_at=None,
        expires_at=row[6],
        created_at=row[7],
    )


@router.get("/support-requests", response_model=List[SupportAccessRequestRead])
async def list_support_access_requests(
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """List pending/active support requests (org_admin or platform_super_admin)."""
    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(ctx.org_id),
        facility_id=str(ctx.facility_id) if ctx.facility_id else None,
        source_channel=ctx.source_channel,
    ):
        if ctx.user.is_platform_staff and ctx.user.platform_role == "platform_super_admin":
            result = await db.execute(
                text("""
                    SELECT sar.id, sar.platform_user_id, u.email, sar.target_org_id,
                           o.name, sar.reason, sar.duration_hours, sar.status,
                           sar.reviewed_by, sar.reviewed_at, sar.expires_at, sar.created_at
                    FROM core_platform.support_access_requests sar
                    JOIN core_auth.users u ON u.id = sar.platform_user_id
                    JOIN core_org.organizations o ON o.id = sar.target_org_id
                    WHERE sar.status IN ('pending', 'approved')
                    ORDER BY sar.created_at DESC
                """)
            )
        elif ctx.user.is_platform_staff:
            result = await db.execute(
                text("""
                    SELECT sar.id, sar.platform_user_id, u.email, sar.target_org_id,
                           o.name, sar.reason, sar.duration_hours, sar.status,
                           sar.reviewed_by, sar.reviewed_at, sar.expires_at, sar.created_at
                    FROM core_platform.support_access_requests sar
                    JOIN core_auth.users u ON u.id = sar.platform_user_id
                    JOIN core_org.organizations o ON o.id = sar.target_org_id
                    WHERE sar.platform_user_id = :uid
                      AND sar.status IN ('pending', 'approved')
                    ORDER BY sar.created_at DESC
                """),
                {"uid": ctx.user_id},
            )
        else:
            # org_admin: only requests for their org
            result = await db.execute(
                text("""
                    SELECT sar.id, sar.platform_user_id, u.email, sar.target_org_id,
                           o.name, sar.reason, sar.duration_hours, sar.status,
                           sar.reviewed_by, sar.reviewed_at, sar.expires_at, sar.created_at
                    FROM core_platform.support_access_requests sar
                    JOIN core_auth.users u ON u.id = sar.platform_user_id
                    JOIN core_org.organizations o ON o.id = sar.target_org_id
                    WHERE sar.target_org_id = :oid
                      AND sar.status IN ('pending', 'approved')
                    ORDER BY sar.created_at DESC
                """),
                {"oid": ctx.org_id},
            )

        rows = result.all()
        requests = []
        for row in rows:
            requests.append(SupportAccessRequestRead(
                id=row[0],
                platform_user_id=row[1],
                platform_user_email=row[2],
                target_org_id=row[3],
                target_org_name=row[4],
                reason=row[5],
                duration_hours=row[6],
                status=row[7],
                reviewed_by=row[8],
                reviewed_at=row[9],
                expires_at=row[10],
                created_at=row[11],
            ))
        return requests


@router.post("/support-requests/{request_id}/review", response_model=SupportAccessRequestRead)
async def review_support_access_request(
    request_id: UUID,
    review: SupportAccessRequestReview,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """org_admin approves/denies a SOX support access request."""
    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(ctx.org_id),
        facility_id=str(ctx.facility_id) if ctx.facility_id else None,
        source_channel=ctx.source_channel,
    ):
        # Find the request
        req_result = await db.execute(
            text("""
                SELECT id, platform_user_id, target_org_id, status, expires_at
                FROM core_platform.support_access_requests
                WHERE id = :rid
            """),
            {"rid": request_id},
        )
        req_row = req_result.first()
        if not req_row:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Support request not found",
            )

        # org_admin can only review requests for their org
        if not (ctx.user.is_platform_staff and ctx.user.platform_role == "platform_super_admin"):
            if str(req_row[2]) != str(ctx.org_id):
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Not authorized to review requests for this organization",
                )

        new_status = review.status
        if new_status not in ("approved", "denied", "revoked"):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Status must be 'approved', 'denied', or 'revoked'",
            )

        if req_row[3] != "pending" and not (req_row[3] == "approved" and new_status == "revoked"):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Request already {req_row[3]}",
            )

        new_expires = (
            datetime.now(timezone.utc)
            if new_status == "revoked"
            else (review.expires_at or req_row[4])
        )
        if new_status == "approved" and not new_expires:
            new_expires = datetime.now(timezone.utc) + timedelta(hours=8)

        await db.execute(
            text("""
                UPDATE core_platform.support_access_requests
                SET status = :status, reviewed_by = :rb, reviewed_at = now(), expires_at = :expires
                WHERE id = :rid
            """),
            {"status": new_status, "rb": ctx.user_id, "expires": new_expires, "rid": request_id},
        )
        db.add(
            LedgerEntry(
                event_type=f"sox_grant_{new_status}",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=UUID(str(req_row[2])),
                facility_id=None,
                source_channel=ctx.source_channel,
                table_name="core_platform.support_access_requests",
                record_id=request_id,
                operation="UPDATE",
                new_values={"status": new_status, "request_id": str(request_id)},
            )
        )
        await db.commit()

        # Fetch updated row with names
        updated = await db.execute(
            text("""
                SELECT sar.id, sar.platform_user_id, u.email, sar.target_org_id,
                       o.name, sar.reason, sar.duration_hours, sar.status,
                       sar.reviewed_by, sar.reviewed_at, sar.expires_at, sar.created_at
                FROM core_platform.support_access_requests sar
                JOIN core_auth.users u ON u.id = sar.platform_user_id
                JOIN core_org.organizations o ON o.id = sar.target_org_id
                WHERE sar.id = :rid
            """),
            {"rid": request_id},
        )
        urow = updated.first()

    return SupportAccessRequestRead(
        id=urow[0],
        platform_user_id=urow[1],
        platform_user_email=urow[2],
        target_org_id=urow[3],
        target_org_name=urow[4],
        reason=urow[5],
        duration_hours=urow[6],
        status=urow[7],
        reviewed_by=urow[8],
        reviewed_at=urow[9],
        expires_at=urow[10],
        created_at=urow[11],
    )


@router.post("/sox-grants/{grant_id}/end-early", response_model=SupportAccessRequestRead)
async def end_sox_grant_early(
    grant_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """End an active/pending SOX support access grant early (grant owner, platform_super_admin, or target org admin)."""
    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(ctx.org_id),
        facility_id=str(ctx.facility_id) if ctx.facility_id else None,
        source_channel=ctx.source_channel,
    ):
        req_result = await db.execute(
            text("""
                SELECT id, platform_user_id, target_org_id, status
                FROM core_platform.support_access_requests
                WHERE id = :rid
            """),
            {"rid": grant_id},
        )
        req_row = req_result.first()
        if not req_row:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="SOX grant not found")

        is_owner = str(req_row[1]) == str(ctx.user_id)
        is_super = bool(ctx.user.is_platform_staff and ctx.user.platform_role == "platform_super_admin")
        is_target_admin = str(req_row[2]) == str(ctx.org_id) and str(ctx.role or "").lower() in (
            "corp_admin",
            "org_admin",
            "super_admin",
        )
        if not (is_owner or is_super or is_target_admin):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Not authorized to end this SOX support access grant",
            )

        if req_row[3] not in ("pending", "approved"):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Grant already {req_row[3]}",
            )

        await db.execute(
            text("""
                UPDATE core_platform.support_access_requests
                SET status = 'revoked', reviewed_by = :rb, reviewed_at = now(), expires_at = now()
                WHERE id = :rid
            """),
            {"rb": ctx.user_id, "rid": grant_id},
        )
        db.add(
            LedgerEntry(
                event_type="sox_grant_ended_early",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=UUID(str(req_row[2])),
                facility_id=None,
                source_channel=ctx.source_channel,
                table_name="core_platform.support_access_requests",
                record_id=grant_id,
                operation="UPDATE",
                new_values={"status": "revoked", "grant_id": str(grant_id), "ended_early": True},
            )
        )
        await db.commit()

        updated = await db.execute(
            text("""
                SELECT sar.id, sar.platform_user_id, u.email, sar.target_org_id,
                       o.name, sar.reason, sar.duration_hours, sar.status,
                       sar.reviewed_by, sar.reviewed_at, sar.expires_at, sar.created_at
                FROM core_platform.support_access_requests sar
                JOIN core_auth.users u ON u.id = sar.platform_user_id
                JOIN core_org.organizations o ON o.id = sar.target_org_id
                WHERE sar.id = :rid
            """),
            {"rid": grant_id},
        )
        urow = updated.first()

    return SupportAccessRequestRead(
        id=urow[0],
        platform_user_id=urow[1],
        platform_user_email=urow[2],
        target_org_id=urow[3],
        target_org_name=urow[4],
        reason=urow[5],
        duration_hours=urow[6],
        status=urow[7],
        reviewed_by=urow[8],
        reviewed_at=urow[9],
        expires_at=urow[10],
        created_at=urow[11],
    )


# ---------------------------------------------------------------------------
# Enter Org (audited org-scoped session for platform staff)
# ---------------------------------------------------------------------------
@router.post("/exit-org", response_model=EnterOrgResponse)
async def exit_org(
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Return a Symphony platform employee's active session to Symphony Orchestrator (Root Org)."""
    _require_platform_staff(ctx)

    role = getattr(ctx.user, "platform_role", None) or "platform_support"
    scope_profile = getattr(ctx.user, "platform_scope_profile", "full") or "full"
    effective_permissions = compute_effective_platform_permissions(role, scope_profile, "platform")
    phi_allowed = scope_profile != "property_only"
    session_id = uuid4()

    access_token = create_access_token(
        user_id=ctx.user_id,
        session_id=session_id,
        org_id=SYMPHONY_ROOT_ORG_ID,
        facility_id=None,
        role=role,
        permissions=effective_permissions,
        source_channel=ctx.source_channel,
        phi_allowed=phi_allowed,
        sox_grant_id=None,
        platform_scope_profile=scope_profile,
    )
    refresh_token = create_refresh_token(
        user_id=ctx.user_id,
        session_id=session_id,
    )

    try:
        async with apply_audit_context(
            db,
            actor_id=str(ctx.user_id),
            actor_role=role,
            session_id=str(session_id),
            org_id=str(SYMPHONY_ROOT_ORG_ID),
            facility_id=None,
            source_channel=ctx.source_channel,
        ):
            db_session = AuthSession(
                id=session_id,
                user_id=ctx.user_id,
                token_hash=None,
                source_channel=ctx.source_channel,
                phi_allowed=phi_allowed,
                expires_at=datetime.now(timezone.utc) + timedelta(hours=24),
            )
            db.add(db_session)

            ledger_entry = LedgerEntry(
                event_type="platform_exit_org",
                actor_id=ctx.user_id,
                actor_role=role,
                session_id=session_id,
                org_id=SYMPHONY_ROOT_ORG_ID,
                facility_id=None,
                source_channel=ctx.source_channel,
                table_name="core_org.organizations",
                record_id=SYMPHONY_ROOT_ORG_ID,
                operation="READ",
                new_values={
                    "action": "exit_org",
                    "from_org_id": str(ctx.org_id) if ctx.org_id else None,
                    "target_org_id": str(SYMPHONY_ROOT_ORG_ID),
                },
            )
            db.add(ledger_entry)
            await db.commit()
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("exit_org failed for user_id=%s", ctx.user_id)
        try:
            await db.rollback()
        except Exception:
            pass
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unable to return to Symphony Orchestrator right now. Please retry.",
        ) from exc

    return EnterOrgResponse(
        access_token=access_token,
        refresh_token=refresh_token,
        expires_in=settings.SESSION_IDLE_TIMEOUT_MINUTES * 60,
        org_id=SYMPHONY_ROOT_ORG_ID,
        facility_id=None,
        has_active_facility=False,
        sox_grant_id=None,
        effective_permissions=effective_permissions,
        role=role,
    )


@router.post("/enter-org/{org_id}", response_model=EnterOrgResponse)
async def enter_org(
    org_id: UUID,
    facility_id: Optional[UUID] = Query(default=None),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Issue an audited, org-scoped session context for platform_super_admin
    or a Symphony employee with an active approved SOX request."""
    _require_platform_staff(ctx)

    if org_id == SYMPHONY_ROOT_ORG_ID:
        return await exit_org(db=db, ctx=ctx)

    try:
        async with apply_audit_context(
            db,
            actor_id=str(ctx.user_id),
            actor_role=ctx.role,
            session_id=str(ctx.session_id),
            org_id=str(ctx.org_id) if ctx.org_id else str(SYMPHONY_ROOT_ORG_ID),
            facility_id=str(ctx.facility_id) if ctx.facility_id else None,
            source_channel=ctx.source_channel,
        ):
            # Get target org (needed for SOX gate check)
            org_result = await db.execute(select(Organization).where(Organization.id == org_id))
            target_org = org_result.scalar_one_or_none()
            if not target_org:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Organization not found",
                )
            if not bool(getattr(target_org, "is_active", True)):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Organization is inactive and cannot be entered",
                )

            # SOX gate logic (Step 8F-A)
            sox_grant_id: Optional[UUID] = None
            if bool(getattr(target_org, "sox_access_gate_enabled", False)):
                # Gate is ON: require an active approved break-glass grant and stamp sox_grant_id
                req_result = await db.execute(
                    text("""
                        SELECT id FROM core_platform.support_access_requests
                        WHERE platform_user_id = :uid
                          AND target_org_id = :oid
                          AND status = 'approved'
                          AND expires_at > now()
                        ORDER BY expires_at DESC
                        LIMIT 1
                    """),
                    {"uid": ctx.user_id, "oid": org_id},
                )
                grant_row = req_result.first()
                if not grant_row:
                    raise HTTPException(
                        status_code=status.HTTP_403_FORBIDDEN,
                        detail="sox_access_required",
                    )
                sox_grant_id = UUID(str(grant_row[0]))
            else:
                # Gate is OFF: allow platform_super_admin and scoped staff directly
                if ctx.user.is_platform_staff and ctx.user.platform_role == "platform_super_admin":
                    pass  # Super admin can always enter
                else:
                    # Scoped staff must have a scope entry
                    scope_result = await db.execute(
                        text("""
                            SELECT 1 FROM core_platform.platform_staff_scopes
                            WHERE platform_user_id = :uid AND target_org_id = :oid
                        """),
                        {"uid": ctx.user_id, "oid": org_id},
                    )
                    if not scope_result.first():
                        raise HTTPException(
                            status_code=status.HTTP_403_FORBIDDEN,
                            detail="Not scoped to enter this organization",
                        )

            # Prefer explicit requested facility_id if active in target org; else first active facility
            target_fac = None
            if facility_id is not None:
                explicit_res = await db.execute(
                    select(Facility).where(
                        Facility.id == facility_id,
                        Facility.org_id == org_id,
                        Facility.is_active == True,  # noqa: E712
                    )
                )
                target_fac = explicit_res.scalar_one_or_none()
            if target_fac is None:
                fac_result = await db.execute(
                    select(Facility).where(
                        Facility.org_id == org_id,
                        Facility.is_active == True,  # noqa: E712
                    ).limit(1)
                )
                target_fac = fac_result.scalar_one_or_none()
            target_facility_id = target_fac.id if target_fac else None
            has_active_facility = target_fac is not None

            # Effective permission intersection: Symphony Role Matrix ∩ Target Org Modules
            scope_profile = getattr(ctx.user, "platform_scope_profile", "full") or "full"
            effective_permissions = compute_effective_platform_permissions(
                ctx.user.platform_role, scope_profile, getattr(target_org, "org_type", None) or "senior_living"
            )
            phi_allowed = scope_profile != "property_only"

            # Create a platform-scoped session token for the target org
            session_id = uuid4()
            access_token = create_access_token(
                user_id=ctx.user_id,
                session_id=session_id,
                org_id=org_id,
                facility_id=target_facility_id,
                role=ctx.user.platform_role or "platform_support",
                permissions=effective_permissions,
                source_channel=ctx.source_channel,
                phi_allowed=phi_allowed,
                sox_grant_id=sox_grant_id,
                platform_scope_profile=scope_profile,
            )
            refresh_token = create_refresh_token(
                user_id=ctx.user_id,
                session_id=session_id,
            )

            # Log enter-org to audit ledger with sox_grant_id provenance
            db_session = AuthSession(
                id=session_id,
                user_id=ctx.user_id,
                token_hash=None,
                source_channel=ctx.source_channel,
                phi_allowed=phi_allowed,
                expires_at=datetime.now(timezone.utc) + timedelta(hours=24),
            )
            db.add(db_session)

            ledger_entry = LedgerEntry(
                event_type="platform_enter_org",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=session_id,
                org_id=org_id,
                facility_id=target_facility_id,
                source_channel=ctx.source_channel,
                table_name="core_org.organizations",
                record_id=org_id,
                operation="READ",
                sox_grant_id=sox_grant_id,
                new_values={
                    "action": "enter_org",
                    "target_org_id": str(org_id),
                    "target_facility_id": str(target_facility_id) if target_facility_id else None,
                    "has_active_facility": has_active_facility,
                    "sox_grant_id": str(sox_grant_id) if sox_grant_id else None,
                    "platform_scope_profile": scope_profile,
                },
            )
            db.add(ledger_entry)
            await db.commit()
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("enter_org failed for user_id=%s org_id=%s", ctx.user_id, org_id)
        try:
            await db.rollback()
        except Exception:
            pass
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unable to enter organization right now. Please retry.",
        ) from exc

    return EnterOrgResponse(
        access_token=access_token,
        refresh_token=refresh_token,
        expires_in=settings.SESSION_IDLE_TIMEOUT_MINUTES * 60,
        org_id=org_id,
        facility_id=target_facility_id,
        has_active_facility=has_active_facility,
        sox_grant_id=sox_grant_id,
        effective_permissions=effective_permissions,
        role=ctx.user.platform_role or "platform_support",
    )


@router.get("/today-summary", response_model=PlatformTodaySummaryRead)
async def get_platform_today_summary(
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Operator command center summary for the Symphony Root Org Today Hub."""
    _require_platform_staff(ctx)
    root_org_id = UUID("00000000-0000-0000-0000-000000000001")

    pending_sox_res = await db.execute(
        text("SELECT COUNT(*) FROM core_platform.support_access_requests WHERE status = 'pending'")
    )
    pending_sox = int(pending_sox_res.scalar() or 0)

    zero_fac_res = await db.execute(
        text("""
            SELECT o.id, o.name, o.account_number, o.org_type
            FROM core_org.organizations o
            LEFT JOIN core_org.facilities f ON f.org_id = o.id AND f.is_active = TRUE
            WHERE o.is_active = TRUE
              AND o.org_type <> 'platform'
              AND o.is_corporation = TRUE
            GROUP BY o.id, o.name, o.account_number, o.org_type
            HAVING COUNT(f.id) = 0
            ORDER BY o.name
        """)
    )
    zero_fac_orgs = [
        PlatformTodayZeroFacilityOrg(
            id=UUID(str(r[0])),
            name=r[1],
            account_number=r[2],
            org_type=r[3],
        )
        for r in zero_fac_res.all()
    ]

    unmatched_feeds_res = await db.execute(
        text("""
            SELECT COUNT(*) FROM core_emar.inbound_pharmacy_orders
            WHERE status = 'unmatched'
        """)
    )
    unmatched_feeds = int(unmatched_feeds_res.scalar() or 0)

    audit_alerts_res = await db.execute(
        text("""
            SELECT COUNT(*) FROM core_audit.ledger
            WHERE created_at >= now() - interval '24 hours'
              AND event_type IN (
                  'narcotic_count_discrepancy',
                  'controlled_count_discrepancy',
                  'controlled_discrepancy_flagged',
                  'diversion_alert',
                  'domain_event:prn.followup_overdue'
              )
        """)
    )
    audit_alerts = int(audit_alerts_res.scalar() or 0)
    try:
        open_disc_res = await db.execute(
            text("""
                SELECT COUNT(*) FROM core_emar.controlled_discrepancies
                WHERE status IN ('open', 'under_investigation')
            """)
        )
        audit_alerts += int(open_disc_res.scalar() or 0)
    except Exception:
        pass

    return PlatformTodaySummaryRead(
        root_org_id=root_org_id,
        pending_sox_requests_count=pending_sox,
        zero_facility_orgs=zero_fac_orgs,
        unmatched_pharmacy_feeds_count=unmatched_feeds,
        recent_audit_alerts_count=audit_alerts,
    )


# ---------------------------------------------------------------------------
# Security Policy
# ---------------------------------------------------------------------------
@router.get("/security-policy/{org_id}", response_model=SecurityPolicyRead)
async def get_security_policy(
    org_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Get org security policy (org_admin or platform_super_admin)."""
    if not (ctx.user.is_platform_staff and ctx.user.platform_role == "platform_super_admin"):
        if str(ctx.org_id) != str(org_id):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Not authorized to view this org's security policy",
            )

    result = await db.execute(select(SecurityPolicy).where(SecurityPolicy.org_id == org_id))
    policy = result.scalar_one_or_none()
    if not policy:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Security policy not found for organization",
        )
    return policy


@router.put("/security-policy/{org_id}", response_model=SecurityPolicyRead)
async def update_security_policy(
    org_id: UUID,
    policy_data: SecurityPolicyUpdate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Update org security policy (org_admin or platform_super_admin)."""
    if not (ctx.user.is_platform_staff and ctx.user.platform_role == "platform_super_admin"):
        if str(ctx.org_id) != str(org_id):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Not authorized to update this org's security policy",
            )

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(ctx.org_id),
        facility_id=str(ctx.facility_id) if ctx.facility_id else None,
        source_channel=ctx.source_channel,
    ):
        result = await db.execute(select(SecurityPolicy).where(SecurityPolicy.org_id == org_id))
        policy = result.scalar_one_or_none()
        if not policy:
            policy = SecurityPolicy(org_id=org_id)
            db.add(policy)
            await db.flush()

        update_data = policy_data.model_dump(exclude_unset=True)
        for field, value in update_data.items():
            setattr(policy, field, value)
        policy.updated_at = datetime.now(timezone.utc)

        await db.commit()
        await db.refresh(policy)

    return policy


# ---------------------------------------------------------------------------
# SOX Gate toggle (Step 8F-A)
# ---------------------------------------------------------------------------
class SoXGateUpdate(BaseModel):
    sox_access_gate_enabled: bool
    sox_max_grant_days: Optional[int] = None


@router.patch("/organizations/{org_id}/sox-gate", response_model=dict)
async def patch_sox_gate(
    org_id: UUID,
    gate_data: SoXGateUpdate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Toggle SOX access gate and/or update max grant days for an org.

    Accessible to platform_super_admin and that org's org_admin.
    Logs to core_audit.ledger.
    """
    # Authorization: platform_super_admin (any org) or org_admin of this org
    if ctx.user.is_platform_staff and ctx.user.platform_role == "platform_super_admin":
        pass  # can toggle any org
    else:
        # Must be org_admin of the target org
        if str(ctx.org_id) != str(org_id):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Not authorized to modify this org's SOX gate",
            )
        # Verify the user has org_admin role at this org
        ufr_result = await db.execute(
            text("""
                SELECT 1 FROM core_auth.user_facility_roles ufr
                JOIN core_auth.users u ON ufr.user_id = u.id
                WHERE ufr.role = 'org_admin'
                  AND ufr.is_active = TRUE
                  AND u.id = :uid
                  AND u.org_id = :oid
            """),
            {"uid": ctx.user_id, "oid": org_id},
        )
        if not ufr_result.first():
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="org_admin role required at target organization",
            )

    if gate_data.sox_max_grant_days is not None:
        if gate_data.sox_max_grant_days < 1 or gate_data.sox_max_grant_days > 180:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="sox_max_grant_days must be between 1 and 180",
            )

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(ctx.org_id),
        facility_id=str(ctx.facility_id) if ctx.facility_id else None,
        source_channel=ctx.source_channel,
    ):
        result = await db.execute(select(Organization).where(Organization.id == org_id))
        org = result.scalar_one_or_none()
        if not org:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Organization not found",
            )

        org.sox_access_gate_enabled = gate_data.sox_access_gate_enabled
        if gate_data.sox_max_grant_days is not None:
            org.sox_max_grant_days = gate_data.sox_max_grant_days
        org.updated_at = datetime.now(timezone.utc)

        await db.commit()
        await db.refresh(org)

        # Log to audit ledger
        ledger_entry = LedgerEntry(
            event_type="phi_write",
            actor_id=ctx.user_id,
            actor_role=ctx.role,
            session_id=str(ctx.session_id),
            org_id=org_id,
            facility_id=ctx.facility_id,
            source_channel=ctx.source_channel,
            table_name="core_org.organizations",
            record_id=org_id,
            operation="UPDATE",
            new_values={
                "action": "patch_sox_gate",
                "sox_access_gate_enabled": org.sox_access_gate_enabled,
                "sox_max_grant_days": org.sox_max_grant_days,
            },
        )
        db.add(ledger_entry)
        await db.commit()

    return {
        "org_id": org_id,
        "sox_access_gate_enabled": org.sox_access_gate_enabled,
        "sox_max_grant_days": org.sox_max_grant_days,
    }


# ---------------------------------------------------------------------------
# User management with geo-security (admin endpoints)
# ---------------------------------------------------------------------------
@router.get("/users/{org_id}", response_model=List[UserWithGeo])
async def list_users_with_geo(
    org_id: UUID,
    facility_id: Optional[UUID] = Query(default=None, description="Strict FAC ID filter for per-property staff isolation"),
    include_org_wide: bool = Query(default=False, description="Corporate Admin toggle to include all facilities in CORP"),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """List users in an org with geo-security fields (strictly scoped by FAC ID for customer communities)."""
    is_corp_or_platform = bool(
        (ctx.user.is_platform_staff and ctx.user.platform_role in ("platform_super_admin", "platform_impl", "super_admin"))
        or str(ctx.role or "").lower() in ("corp_admin", "org_admin", "super_admin", "platform_super_admin")
    )
    if not (ctx.user.is_platform_staff and ctx.user.platform_role == "platform_super_admin"):
        if str(ctx.org_id) != str(org_id):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Not authorized to list users for this org",
            )

    # Check whether target org is the internal Symphony root org (org_type == 'platform').
    # For all customer tenant orgs, exclude internal Symphony platform staff so they live
    # exclusively under Symphony Platform Console > Symphony Teams & Scopes.
    org_type_res = await db.execute(
        select(Organization.org_type).where(Organization.id == org_id)
    )
    target_org_type = org_type_res.scalar_one_or_none()

    is_root_org = target_org_type == "platform" or org_id == SYMPHONY_ROOT_ORG_ID

    # Community-level admins can ONLY inspect their own FAC ID — never org-wide or another FAC ID.
    effective_facility_id = facility_id
    if not is_root_org and not is_corp_or_platform:
        effective_facility_id = ctx.facility_id
        include_org_wide = False

    if is_root_org:
        # Symphony Sanctuary Root Org lists ONLY active internal Symphony platform employees.
        stmt = select(User).where(User.is_platform_staff == True, User.is_active == True)  # noqa: E712
    else:
        stmt = select(User).where(
            User.org_id == org_id,
            User.is_platform_staff == False,  # noqa: E712
            or_(
                User.platform_role.is_(None),
                User.platform_role.notin_(
                    ("platform_super_admin", "platform_support", "platform_impl", "super_admin")
                ),
            ),
        )
    result = await db.execute(stmt.order_by(User.email))
    raw_users = result.scalars().all()
    if is_root_org:
        users = [
            u
            for u in raw_users
            if bool(getattr(u, "is_platform_staff", False))
            and bool(getattr(u, "is_active", True))
        ]
    else:
        users = [
            u
            for u in raw_users
            if not bool(getattr(u, "is_platform_staff", False))
            and getattr(u, "platform_role", None)
            not in ("platform_super_admin", "platform_support", "platform_impl", "super_admin")
        ]

    user_list = []
    for u in users:
        # Get facility assignments & primary role
        fac_result = await db.execute(
            text(
                """
                SELECT facility_id, role
                FROM core_auth.user_facility_roles
                WHERE user_id = :uid AND is_active
                ORDER BY granted_at ASC NULLS LAST
                """
            ),
            {"uid": u.id},
        )
        ufr_rows = fac_result.all()
        facility_ids = [UUID(str(row[0])) for row in ufr_rows if row and row[0] is not None]
        primary_role = next((str(row[1]) for row in ufr_rows if row and len(row) > 1 and row[1]), None)

        # Strict per-property isolation: when scoped to a FAC ID (unless Corp Admin opted into org-wide),
        # only include users actively assigned to that exact FAC ID. Corporate Portfolio Admins
        # without a role at the selected facility stay hidden until "Include org-wide staff" is ON.
        if not is_root_org and effective_facility_id is not None and not include_org_wide:
            if effective_facility_id not in facility_ids:
                continue

        user_list.append(UserWithGeo(
            id=u.id,
            email=u.email,
            full_name=u.full_name,
            phone=getattr(u, "phone", None),
            title_credential=getattr(u, "title_credential", None),
            address=getattr(u, "address", None),
            emergency_contact_name=getattr(u, "emergency_contact_name", None),
            emergency_contact_relationship=getattr(u, "emergency_contact_relationship", None),
            emergency_contact_phone=getattr(u, "emergency_contact_phone", None),
            is_active=u.is_active,
            is_platform_staff=u.is_platform_staff,
            platform_role=u.platform_role,
            org_id=u.org_id,
            facility_id=facility_ids[0] if facility_ids else None,
            facility_ids=facility_ids,
            assigned_facilities=facility_ids,
            role=primary_role,
            geo_policy=UserGeoPolicy(
                geo_restriction_enabled=bool(getattr(u, "geo_restriction_enabled", False) or False),
                geo_enforcement_mode=getattr(u, "geo_enforcement_mode", None) or "enforce",
                geo_allowed_countries=list(getattr(u, "geo_allowed_countries", None) or []),
                geo_allowed_states=list(getattr(u, "geo_allowed_states", None) or []),
                geo_allowed_cidrs=list(getattr(u, "geo_allowed_cidrs", None) or []),
                geo_allow_private_lan=(
                    True
                    if getattr(u, "geo_allow_private_lan", None) is None
                    else bool(u.geo_allow_private_lan)
                ),
            ),
            password_expires_at=u.password_expires_at,
            force_password_change=u.force_password_change,
            must_change_password=bool(getattr(u, "force_password_change", False)),
            has_password=bool(getattr(u, "password_hash", None)),
            has_shift_pin=bool(getattr(u, "pin_hash", None)),
            webauthn_enrolled=False,
        ))
    return user_list


# ---------------------------------------------------------------------------
# Staff & Roles — Edit Staff Member drawer backend
# ---------------------------------------------------------------------------
_STAFF_ROLE_ALIASES = {
    "corp": "org_admin",
    "corp_admin": "org_admin",
    "admin": "facility_admin",
    "executive_director": "facility_admin",
    "don": "director_nursing",
    "qma": "med_aide",
    "med_tech": "med_aide",
    "cna": "cna",
    "cpt": "pharmacy_tech",
    "cph": "pharmacy_tech",
    "prop": "maintenance",
    "vend": "maintenance",
    "bill": "billing",
}
_STAFF_VALID_ROLE_KEYS = {
    "super_admin", "org_admin", "facility_admin", "director_nursing", "rn",
    "lpn", "np", "pa", "md", "do", "rph", "cna", "med_aide", "caregiver",
    "pharmacy_tech", "billing", "maintenance", "family", "resident",
    "platform_super_admin",
}
_PRIVILEGED_STAFF_ROLES = {
    "super_admin", "org_admin", "facility_admin", "director_nursing",
    "rph", "md", "do", "np", "pa",
}


def _normalize_staff_role_key(raw: str | None) -> str | None:
    if raw is None or not str(raw).strip():
        return None
    candidate = str(raw).strip().lower()
    candidate = _STAFF_ROLE_ALIASES.get(candidate, candidate)
    if candidate not in _STAFF_VALID_ROLE_KEYS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unsupported role '{raw}' for staff assignment.",
        )
    return candidate


def _assert_can_manage_staff(ctx: AuthContext, target_org_id: UUID) -> None:
    if ctx.user.is_platform_staff and ctx.user.platform_role in ("platform_super_admin", "super_admin"):
        return
    if str(ctx.org_id) != str(target_org_id):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authorized to manage staff for this organization",
        )
    if str(ctx.role or "").lower() not in (
        "super_admin", "org_admin", "corp_admin", "facility_admin", "director_nursing",
        "platform_super_admin",
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Administrator role required to manage staff",
        )


async def _load_managed_staff_user(db: AsyncSession, user_id: UUID, ctx: AuthContext) -> User:
    user_res = await db.execute(select(User).where(User.id == user_id))
    user = user_res.scalar_one_or_none()
    if not user or getattr(user, "is_platform_staff", False):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Staff user not found")
    _assert_can_manage_staff(ctx, user.org_id)
    return user


async def _active_ufr_rows(db: AsyncSession, user_id: UUID):
    res = await db.execute(
        text(
            """
            SELECT facility_id, role
            FROM core_auth.user_facility_roles
            WHERE user_id = :uid AND is_active
            ORDER BY granted_at ASC NULLS LAST
            """
        ),
        {"uid": user_id},
    )
    return res.all()


def _user_geo_from_row(u: User, facility_ids: list[UUID], primary_role: str | None) -> UserWithGeo:
    return UserWithGeo(
        id=u.id,
        email=u.email,
        full_name=u.full_name,
        phone=getattr(u, "phone", None),
        title_credential=getattr(u, "title_credential", None),
        address=getattr(u, "address", None),
        emergency_contact_name=getattr(u, "emergency_contact_name", None),
        emergency_contact_relationship=getattr(u, "emergency_contact_relationship", None),
        emergency_contact_phone=getattr(u, "emergency_contact_phone", None),
        is_active=u.is_active,
        is_platform_staff=u.is_platform_staff,
        platform_role=u.platform_role,
        org_id=u.org_id,
        facility_id=facility_ids[0] if facility_ids else None,
        facility_ids=facility_ids,
        assigned_facilities=facility_ids,
        role=primary_role,
        geo_policy=UserGeoPolicy(
            geo_restriction_enabled=bool(getattr(u, "geo_restriction_enabled", False) or False),
            geo_enforcement_mode=getattr(u, "geo_enforcement_mode", None) or "enforce",
            geo_allowed_countries=list(getattr(u, "geo_allowed_countries", None) or []),
            geo_allowed_states=list(getattr(u, "geo_allowed_states", None) or []),
            geo_allowed_cidrs=list(getattr(u, "geo_allowed_cidrs", None) or []),
            geo_allow_private_lan=(
                True
                if getattr(u, "geo_allow_private_lan", None) is None
                else bool(u.geo_allow_private_lan)
            ),
        ),
        password_expires_at=getattr(u, "password_expires_at", None),
        force_password_change=bool(getattr(u, "force_password_change", False)),
        must_change_password=bool(getattr(u, "force_password_change", False)),
        has_password=bool(getattr(u, "password_hash", None)),
        has_shift_pin=bool(getattr(u, "pin_hash", None)),
        webauthn_enrolled=False,
    )


async def _build_user_geo(db: AsyncSession, user: User) -> UserWithGeo:
    ufr_rows = await _active_ufr_rows(db, user.id)
    facility_ids = [UUID(str(row[0])) for row in ufr_rows if row and row[0] is not None]
    primary_role = next((str(row[1]) for row in ufr_rows if row and len(row) > 1 and row[1]), None)
    return _user_geo_from_row(user, facility_ids, primary_role)


def _generate_temp_staff_password() -> str:
    alphabet_upper = string.ascii_uppercase
    alphabet_lower = string.ascii_lowercase
    alphabet_digits = string.digits
    symbols = "!@#$%^&*"
    core_chars = (
        [secrets.choice(alphabet_upper) for _ in range(2)]
        + [secrets.choice(alphabet_lower) for _ in range(6)]
        + [secrets.choice(alphabet_digits) for _ in range(3)]
        + [secrets.choice(symbols) for _ in range(2)]
    )
    secrets.SystemRandom().shuffle(core_chars)
    return "".join(core_chars)


async def _sync_user_facility_roles(
    db: AsyncSession,
    *,
    target_user: User,
    target_org_id: UUID,
    facility_ids: list[UUID] | None,
    role_key: str | None,
    actor_id: UUID,
) -> None:
    """Reconcile active user_facility_roles rows for profile/scope edits."""
    existing_res = await db.execute(
        select(UserFacilityRole).where(
            UserFacilityRole.user_id == target_user.id,
            UserFacilityRole.is_active == True,  # noqa: E712
        )
    )
    existing_rows = list(existing_res.scalars().all())
    normalized_role = _normalize_staff_role_key(role_key) if role_key is not None else None

    if facility_ids is None:
        # Role-only change: update every active assignment's role.
        if normalized_role:
            for row in existing_rows:
                old_role = str(row.role)
                if old_role != normalized_role:
                    if (
                        str(target_user.id) == str(actor_id)
                        and normalized_role in _PRIVILEGED_STAFF_ROLES
                    ):
                        raise HTTPException(
                            status_code=status.HTTP_400_BAD_REQUEST,
                            detail="SOX segregation of duties: cannot change your own privileged role.",
                        )
                    row.role = normalized_role
                    row.granted_by = actor_id
                    row.updated_at = datetime.now(timezone.utc)
            await db.flush()
        return

    desired = list(dict.fromkeys(facility_ids))
    if desired:
        fac_res = await db.execute(
            select(Facility.id).where(
                Facility.id.in_(desired),
                Facility.org_id == target_org_id,
                Facility.is_active == True,  # noqa: E712
            )
        )
        valid_facs = {UUID(str(row[0])) for row in fac_res.all()}
        if len(valid_facs) != len(desired):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="One or more facility_ids do not belong to the staff member's organization.",
            )

    desired_set = set(desired)
    existing_by_fac = {UUID(str(row.facility_id)): row for row in existing_rows}

    # Deactivate assignments removed from scope first (partial unique index on active rows).
    for row in existing_rows:
        if UUID(str(row.facility_id)) not in desired_set:
            row.is_active = False
            row.updated_at = datetime.now(timezone.utc)
    await db.flush()

    fallback_role = normalized_role or (
        str(existing_rows[0].role) if existing_rows else "rn"
    )
    for fid in desired:
        row = existing_by_fac.get(fid)
        if row is not None:
            if str(row.role) != fallback_role:
                if (
                    str(target_user.id) == str(actor_id)
                    and fallback_role in _PRIVILEGED_STAFF_ROLES
                ):
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="SOX segregation of duties: cannot change your own privileged role.",
                    )
                row.role = fallback_role
                row.granted_by = actor_id
                row.updated_at = datetime.now(timezone.utc)
            row.is_active = True
        else:
            if (
                str(target_user.id) == str(actor_id)
                and fallback_role in _PRIVILEGED_STAFF_ROLES
            ):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="SOX segregation of duties: an admin cannot grant themselves a privileged role.",
                )
            db.add(
                UserFacilityRole(
                    user_id=target_user.id,
                    facility_id=fid,
                    role=fallback_role,
                    granted_by=actor_id,
                    is_active=True,
                )
            )
    await db.flush()


_PROFILE_FIELDS = (
    "full_name",
    "title_credential",
    "phone",
    "address",
    "emergency_contact_name",
    "emergency_contact_relationship",
    "emergency_contact_phone",
)


@router.patch("/users/{user_id}/profile", response_model=UserWithGeo)
async def update_staff_profile(
    user_id: UUID,
    payload: StaffProfileUpdate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Edit a staff member's profile/contact info, role, and community scope."""
    target_user = await _load_managed_staff_user(db, user_id, ctx)
    target_org_id = target_user.org_id
    fields_set = payload.model_fields_set
    old_values = {f: getattr(target_user, f, None) for f in _PROFILE_FIELDS}
    old_ufr_rows = await _active_ufr_rows(db, target_user.id)
    old_values["role"] = old_ufr_rows[0][1] if old_ufr_rows else None
    old_values["facility_ids"] = sorted(str(r[0]) for r in old_ufr_rows if r and r[0])

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id) if ctx.session_id else None,
        org_id=str(target_org_id),
        facility_id=str(ctx.facility_id) if ctx.facility_id else None,
        source_channel=ctx.source_channel,
    ):
        for field in _PROFILE_FIELDS:
            if field in fields_set:
                raw = getattr(payload, field)
                if field == "full_name":
                    if raw is None or not str(raw).strip():
                        raise HTTPException(
                            status_code=status.HTTP_400_BAD_REQUEST,
                            detail="Full name cannot be blank.",
                        )
                    setattr(target_user, field, str(raw).strip())
                else:
                    cleaned = raw.strip() if isinstance(raw, str) else raw
                    setattr(target_user, field, cleaned if cleaned not in ("", None) else None)

        if "role_key" in fields_set or "facility_ids" in fields_set:
            await _sync_user_facility_roles(
                db,
                target_user=target_user,
                target_org_id=target_org_id,
                facility_ids=payload.facility_ids if "facility_ids" in fields_set else None,
                role_key=payload.role_key if "role_key" in fields_set else None,
                actor_id=UUID(str(ctx.user_id)),
            )

        target_user.updated_at = datetime.now(timezone.utc)
        await db.flush()
        ufr_rows = await _active_ufr_rows(db, target_user.id)
        new_values = {f: getattr(target_user, f, None) for f in _PROFILE_FIELDS}
        new_values["role"] = ufr_rows[0][1] if ufr_rows else None
        new_values["facility_ids"] = sorted(str(r[0]) for r in ufr_rows if r and r[0])
        db.add(
            LedgerEntry(
                event_type="staff_profile_updated",
                actor_id=UUID(str(ctx.user_id)),
                actor_role=ctx.role,
                session_id=UUID(str(ctx.session_id)) if ctx.session_id else None,
                org_id=target_org_id,
                facility_id=UUID(str(ctx.facility_id)) if ctx.facility_id else None,
                source_channel=ctx.source_channel,
                table_name="core_auth.users",
                record_id=target_user.id,
                operation="UPDATE",
                old_values=old_values,
                new_values=new_values,
            )
        )
        await db.commit()
        await db.refresh(target_user)

    return await _build_user_geo(db, target_user)


@router.put("/users/{user_id}/security", response_model=UserWithGeo)
async def update_user_security(
    user_id: UUID,
    payload: UserSecurityUpdate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Update per-user multi-property assignments and geo-security policy."""
    target_user = await _load_managed_staff_user(db, user_id, ctx)
    target_org_id = target_user.org_id
    old_ufr_rows = await _active_ufr_rows(db, target_user.id)
    old_values = {
        "facility_ids": sorted(str(r[0]) for r in old_ufr_rows if r and r[0]),
        "geo_restriction_enabled": bool(getattr(target_user, "geo_restriction_enabled", False)),
        "geo_enforcement_mode": getattr(target_user, "geo_enforcement_mode", None) or "enforce",
    }

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id) if ctx.session_id else None,
        org_id=str(target_org_id),
        facility_id=str(ctx.facility_id) if ctx.facility_id else None,
        source_channel=ctx.source_channel,
    ):
        await _sync_user_facility_roles(
            db,
            target_user=target_user,
            target_org_id=target_org_id,
            facility_ids=list(payload.facility_ids or []),
            role_key=None,
            actor_id=UUID(str(ctx.user_id)),
        )
        if payload.geo_policy is not None:
            gp = payload.geo_policy
            target_user.geo_restriction_enabled = bool(gp.geo_restriction_enabled)
            target_user.geo_enforcement_mode = (
                gp.geo_enforcement_mode if gp.geo_enforcement_mode in ("enforce", "audit_only") else "enforce"
            )
            target_user.geo_allowed_countries = list(gp.geo_allowed_countries or ["US"])
            target_user.geo_allowed_states = list(gp.geo_allowed_states or [])
            target_user.geo_allowed_cidrs = list(gp.geo_allowed_cidrs or [])
            target_user.geo_allow_private_lan = bool(gp.geo_allow_private_lan)
        target_user.updated_at = datetime.now(timezone.utc)
        await db.flush()
        ufr_rows = await _active_ufr_rows(db, target_user.id)
        new_values = {
            "facility_ids": sorted(str(r[0]) for r in ufr_rows if r and r[0]),
            "geo_restriction_enabled": bool(getattr(target_user, "geo_restriction_enabled", False)),
            "geo_enforcement_mode": getattr(target_user, "geo_enforcement_mode", None) or "enforce",
        }
        db.add(
            LedgerEntry(
                event_type="staff_security_updated",
                actor_id=UUID(str(ctx.user_id)),
                actor_role=ctx.role,
                session_id=UUID(str(ctx.session_id)) if ctx.session_id else None,
                org_id=target_org_id,
                facility_id=UUID(str(ctx.facility_id)) if ctx.facility_id else None,
                source_channel=ctx.source_channel,
                table_name="core_auth.users",
                record_id=target_user.id,
                operation="UPDATE",
                old_values=old_values,
                new_values=new_values,
            )
        )
        await db.commit()
        await db.refresh(target_user)

    return await _build_user_geo(db, target_user)


@router.post("/users/{user_id}/reset-password", response_model=StaffPasswordResetResponse)
async def reset_staff_password(
    user_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Issue a one-time temporary password and force rotation at next login."""
    target_user = await _load_managed_staff_user(db, user_id, ctx)
    target_org_id = target_user.org_id
    temp_password = _generate_temp_staff_password()

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id) if ctx.session_id else None,
        org_id=str(target_org_id),
        facility_id=str(ctx.facility_id) if ctx.facility_id else None,
        source_channel=ctx.source_channel,
    ):
        target_user.password_hash = hash_password(temp_password)
        target_user.force_password_change = True
        target_user.password_changed_at = datetime.now(timezone.utc)
        target_user.updated_at = datetime.now(timezone.utc)
        await db.execute(
            text("DELETE FROM core_auth.sessions WHERE user_id = :uid"),
            {"uid": target_user.id},
        )
        await db.execute(
            text("DELETE FROM core_auth.active_shift_sessions WHERE user_id = :uid"),
            {"uid": target_user.id},
        )
        db.add(
            LedgerEntry(
                event_type="staff_password_reset",
                actor_id=UUID(str(ctx.user_id)),
                actor_role=ctx.role,
                session_id=UUID(str(ctx.session_id)) if ctx.session_id else None,
                org_id=target_org_id,
                facility_id=UUID(str(ctx.facility_id)) if ctx.facility_id else None,
                source_channel=ctx.source_channel,
                table_name="core_auth.users",
                record_id=target_user.id,
                operation="UPDATE",
                old_values={"password_rotated": False},
                new_values={"password_rotated": True, "must_change_password": True},
            )
        )
        await db.commit()

    return StaffPasswordResetResponse(
        id=target_user.id,
        email=target_user.email,
        temporary_password=temp_password,
        must_change_password=True,
    )


@router.patch("/users/{user_id}/status", response_model=UserWithGeo)
async def update_staff_status(
    user_id: UUID,
    payload: StaffStatusUpdate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Deactivate or reactivate a staff account without deleting audit/eMAR history."""
    target_user = await _load_managed_staff_user(db, user_id, ctx)
    if not payload.is_active and str(target_user.id) == str(ctx.user_id):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="You cannot deactivate your own account.",
        )
    target_org_id = target_user.org_id
    old_status = bool(target_user.is_active)

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id) if ctx.session_id else None,
        org_id=str(target_org_id),
        facility_id=str(ctx.facility_id) if ctx.facility_id else None,
        source_channel=ctx.source_channel,
    ):
        target_user.is_active = bool(payload.is_active)
        target_user.updated_at = datetime.now(timezone.utc)
        if not payload.is_active:
            await db.execute(
                text("DELETE FROM core_auth.sessions WHERE user_id = :uid"),
                {"uid": target_user.id},
            )
            await db.execute(
                text("DELETE FROM core_auth.active_shift_sessions WHERE user_id = :uid"),
                {"uid": target_user.id},
            )
        db.add(
            LedgerEntry(
                event_type="staff_account_deactivated" if not payload.is_active else "staff_account_reactivated",
                actor_id=UUID(str(ctx.user_id)),
                actor_role=ctx.role,
                session_id=UUID(str(ctx.session_id)) if ctx.session_id else None,
                org_id=target_org_id,
                facility_id=UUID(str(ctx.facility_id)) if ctx.facility_id else None,
                source_channel=ctx.source_channel,
                table_name="core_auth.users",
                record_id=target_user.id,
                operation="UPDATE",
                old_values={"is_active": old_status},
                new_values={"is_active": bool(payload.is_active)},
            )
        )
        await db.commit()
        await db.refresh(target_user)

    return await _build_user_geo(db, target_user)
