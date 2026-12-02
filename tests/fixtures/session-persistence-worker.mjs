// Dedicated worker for the genuine process-restart session test. It boots only
// the middleware needed to prove that a session written by one Node.js process
// is readable by another, using the real session configuration.
import express from "express";
import mongoose from "mongoose";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { sessionMiddleware } from "../../config/session.js";
import { authRouter } from "../../routes/auth.js";
import { attachUser, requireAuth } from "../../middleware/auth.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mongoUri = process.env.MONGODB_URI;
const sessionSecret = process.env.SESSION_SECRET;

if (!mongoUri || !sessionSecret) {
  console.error("session worker: MONGODB_URI and SESSION_SECRET are required");
  process.exit(1);
}

await mongoose.connect(mongoUri);

const app = express();
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "..", "..", "views"));
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(sessionMiddleware({ secret: sessionSecret, isProduction: false }));
app.use((req, _res, next) => {
  req.flash = () => [];
  next();
});
app.use(attachUser);
app.use(authRouter);
app.get("/account", requireAuth, (req, res) =>
  res.json({
    id: String(req.user._id),
    role: req.user.role,
    name: req.user.name,
    cart: req.session.cart || null,
  }),
);
app.post("/test/cart", (req, res) => {
  req.session.cart = req.body;
  res.json({ ok: true });
});

const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
process.stdout.write(`WORKER_PORT=${server.address().port}\n`);

async function shutdown() {
  await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
