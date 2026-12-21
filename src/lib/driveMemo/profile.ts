export const profileLimits = { displayName: 60, role: 100, bio: 1000, customInstructions: 3000 } as const;
export type PersonalProfile = Record<keyof typeof profileLimits, string>;
const fields = Object.keys(profileLimits) as (keyof PersonalProfile)[];

export function parseProfile(text: string): PersonalProfile | null {
  if (text === "") {
    return { displayName: "", role: "", bio: "", customInstructions: "" };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== fields.length) {
    return null;
  }
  const profile = value as PersonalProfile;
  return fields.every(field => Object.hasOwn(profile, field) && typeof profile[field] === "string") ? profile : null;
}

export function serializeProfile({ displayName, role, bio, customInstructions }: PersonalProfile): string {
  if (!displayName && !role && !bio && !customInstructions) { return ""; }
  return JSON.stringify({ displayName, role, bio, customInstructions });
}

export function isValidProfile(profile: PersonalProfile): boolean {
  return !/[\r\n]/.test(profile.displayName) && !/[\r\n]/.test(profile.role) &&
    fields.every(field => profile[field].length <= profileLimits[field] && profile[field].isWellFormed()) &&
    fields.some(field => profile[field].trim().length > 0);
}
