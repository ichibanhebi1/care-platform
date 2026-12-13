# backend/app/db/base.py
# Symphony (care-platform) - SQLAlchemy declarative base

from sqlalchemy.orm import DeclarativeBase


class Base(DeclarativeBase):
    """Base class for all SQLAlchemy models."""
    pass