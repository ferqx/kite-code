// Local complete suites still exercise TUI. This flag only scopes hosted fixtures.
export const includeTuiJourneys = process.env.KITE_CI_NO_TUI !== '1';
