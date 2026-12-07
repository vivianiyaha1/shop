// Netlify entry for the whole backend. All logic lives in ../../src
import { setup } from "../../src/platform.mjs";
import { handle } from "../../src/api.mjs";

export default async (req) => {
  await setup();
  return handle(req);
};
export const config = { path: "/api/*" };
