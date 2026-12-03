import { vercelNeonHandler } from "../server/neon.js";

export default { fetch: vercelNeonHandler("featured") };
