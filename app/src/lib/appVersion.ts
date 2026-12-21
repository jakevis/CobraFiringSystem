/** The app's version (app.json), written into export files. */
import app from "../../app.json";

export const APP_VERSION: string = typeof app.expo?.version === "string" ? app.expo.version : "unknown";
