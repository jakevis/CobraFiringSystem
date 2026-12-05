/**
 * Sets the app target's DEVELOPMENT_TEAM from the APPLE_TEAM_ID environment
 * variable at prebuild time, so the team id never has to be in a committed
 * file. Put it in app/.env.local (git-ignored by `.env*.local`), which
 * `expo prebuild` and `expo run:ios` load:
 *
 *   APPLE_TEAM_ID=XXXXXXXXXX
 *
 * The generated ios/ project (also git-ignored) then carries the team, so
 * Xcode, `xcodebuild` and `npx expo run:ios --device` all sign with it.
 * Without the variable this does nothing and the team is picked in Xcode.
 */
const { IOSConfig } = require("expo/config-plugins");

module.exports = function withLocalAppleTeam(config) {
  const team = (process.env.APPLE_TEAM_ID || "").trim();
  if (!team) return config;
  if (!/^[A-Z0-9]{10}$/.test(team)) {
    throw new Error("APPLE_TEAM_ID must be the 10-character Apple team id (letters and digits).");
  }
  return IOSConfig.DevelopmentTeam.withDevelopmentTeam(config, { appleTeamId: team });
};
