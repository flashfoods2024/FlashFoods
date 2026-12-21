import express from "express";
import path from "path";
import { fileURLToPath } from "url";

const assetLinksRouter = express.Router();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const assetLinksPath = path.join(
  __dirname,
  "..",
  "public",
  ".well-known",
  "assetlinks.json",
);

assetLinksRouter.get("/assetlinks.json", (req, res, next) => {
  res.type("application/json");
  res.set("Cache-Control", "public, max-age=3600");
  res.sendFile(assetLinksPath, { dotfiles: "allow" }, (error) => {
    if (error) next(error);
  });
});

export { assetLinksRouter };
