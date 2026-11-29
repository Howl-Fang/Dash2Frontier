// Validation rules shared by the account endpoints and the browser forms.
// Keeping one copy means the client hint and the server check cannot drift.

export const USERNAME_PATTERN = /^[A-Za-z0-9_]{3,16}$/;
export const PASSWORD_MIN = 6;
export const PASSWORD_MAX = 64;
export const NAME_MAX = 16;
