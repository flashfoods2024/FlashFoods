import session from "express-session";
import MongoStore from "connect-mongo";
import mongoose from "mongoose";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Seven-day inactivity window, shared by the cookie and the Mongo TTL index so
 * the browser and the server expire a session at the same moment.
 */
export const SESSION_TTL_MS = 7 * DAY_MS;

/**
 * Sessions live in the app's existing MongoDB database, so a restart, deploy
 * or second instance keeps every logged-in user signed in. connect-mongo waits
 * on the mongoose connection opened by connectDb(); no second pool is created.
 * There is deliberately no MemoryStore fallback: if Mongo is unreachable,
 * connectDb() already refuses to start and per-request store errors surface as
 * 500s instead of silently moving sessions back into process memory.
 */
function connectedClientPromise() {
  const connection = mongoose.connection;
  if (connection.readyState === 1) {
    return Promise.resolve(connection.getClient());
  }
  // server.js builds this middleware before connectDb(), so the client only
  // exists once the shared connection emits "connected" (asPromise() resolves
  // immediately at that point and would hand over an undefined client).
  return new Promise((resolve, reject) => {
    const onConnected = () => {
      connection.removeListener("error", onError);
      resolve(connection.getClient());
    };
    const onError = (err) => {
      connection.removeListener("connected", onConnected);
      reject(err);
    };
    connection.once("connected", onConnected);
    connection.once("error", onError);
  });
}

export function createSessionStore() {
  return MongoStore.create({
    clientPromise: connectedClientPromise(),
    collectionName: "sessions",
    ttl: SESSION_TTL_MS / 1000,
    autoRemove: "native",
  });
}

/**
 * `rolling` re-issues the cookie and touches the stored session on every valid
 * request, so both the cookie expiry and the Mongo `expires` field move forward
 * together. After seven days with no requests, both lapse.
 */
export function sessionMiddleware({ secret, isProduction, store = createSessionStore() }) {
  return session({
    secret,
    store,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      secure: isProduction,
      maxAge: SESSION_TTL_MS,
    },
  });
}
