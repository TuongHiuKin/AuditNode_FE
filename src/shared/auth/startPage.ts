/**
 * The page each role starts on: a system administrator opens the administration pages, everybody
 * else the server inventory. "/", an unknown address, signing in and the logo all use this.
 */
export const ADMINISTRATION_START_PAGE = "/admin/users";
export const DEFAULT_START_PAGE = "/inventory/servers";

export function startPagePath(roles: readonly string[]): string {
  return roles.includes("SystemAdmin") ? ADMINISTRATION_START_PAGE : DEFAULT_START_PAGE;
}
