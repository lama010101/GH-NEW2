export const FIREBASE_IMAGE_HOST = "firebasestorage.googleapis.com";
export const SUPABASE_IMAGE_ORIGIN = "https://gzvixlvkwjsrtmtybtkf.supabase.co";
export const SUPABASE_IMAGE_PATH_PREFIX = "/storage/v1/object/public/event-images/";

const SQL_ALIAS_PATTERN = /^[a-z_][a-z0-9_]*$/;

export function isAllowedImageUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }

  if (parsed.protocol !== "https:") return false;

  const hostname = parsed.hostname.toLowerCase();
  if (hostname === FIREBASE_IMAGE_HOST) return true;

  return (
    parsed.origin === SUPABASE_IMAGE_ORIGIN &&
    parsed.pathname.startsWith(SUPABASE_IMAGE_PATH_PREFIX)
  );
}

export function imageUrlEligibleSql(alias: string): string {
  if (!SQL_ALIAS_PATTERN.test(alias)) {
    throw new Error(`Invalid SQL alias: ${alias}`);
  }

  return `(${alias}.url LIKE 'https://${FIREBASE_IMAGE_HOST}/%' OR ${alias}.url LIKE '${SUPABASE_IMAGE_ORIGIN}${SUPABASE_IMAGE_PATH_PREFIX}%')`;
}
