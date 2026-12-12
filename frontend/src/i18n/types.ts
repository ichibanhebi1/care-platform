export type LocaleCode = 'en-US' | 'en-GB' | 'es' | 'fr' | 'ja' | 'de';

export interface TranslationDict {
  code: LocaleCode;
  label: string;
  shortLabel: string;
  regionLabel: string;
  dateFormatHint: string;
  default24h: boolean;
  allow12hToggle: boolean;
  nav: {
    today: string;
    todaySub: string;
    census: string;
    censusSub: string;
    ehr: string;
    ehrSub: string;
    pharmacy: string;
    pharmacySub: string;
    property: string;
    propertySub: string;
    billing: string;
    billingSub: string;
    admin: string;
    adminSub: string;
  };
  login: {
    badge: string;
    headline: string;
    subheadline: string;
    rosterTitle: string;
    rosterSubtitle: string;
    signInPasskey: string;
    verifyingPasskey: string;
    tabPasskey: string;
    tabPin: string;
    tabSso: string;
    pinLabel: string;
    pinHint: string;
    pinSubmit: string;
    ssoSubmit: string;
    demoQuickEnter: string;
    pausedPrefix: string;
    enterBtn: string;
    resumeBtn: string;
    selectedReady: string;
  };
  topBar: {
    searchPlaceholder: string;
    ticketBtn: string;
    lyricLabel: string;
    lockBtn: string;
    signOutBtn: string;
    switchUserSignOut: string;
    companionStyleLabel: string;
    illustratedWisp: string;
    minimalistGlyph: string;
  };
  chips: {
    allergy: string;
    'fall-risk': string;
    'vitals-hold': string;
    'prn-timer': string;
  };
  ehr: {
    tabEmar: string;
    tabCarePlan: string;
    tabAssessments: string;
    tabVitals: string;
    tabNotes: string;
    bpLabel: string;
    prnLabel: string;
    controlledLabel: string;
    administerBtn: string;
    cosignBtn: string;
    holdReviewBtn: string;
    recheckBpBtn: string;
    latestVitals: string;
    f1SignPass: string;
    f2RecordVitals: string;
    f3PrnFollowUp: string;
    f4FlagPharmacy: string;
  };
  today: {
    hubEyebrow: string;
    greeting: string;
    needsYourEyes: string;
    activeLabel: string;
    medPassTitle: string;
    dueNow: string;
    upcoming: string;
    completed: string;
    chartBtn: string;
  };
  lyric: {
    title: string;
    subtitle: string;
    contextOnScreen: string;
    tabStaging: string;
    tabReports: string;
    airlockShortcut: string;
  };
}
