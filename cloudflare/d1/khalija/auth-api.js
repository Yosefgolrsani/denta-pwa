// KHALIJA ONLY: compose isolated auth, business, booking, admin and public handlers.
// Imported only by cloudflare/khalija-worker.js; never references the Denta backend.
import { createKhalijaApi } from "./api.js";
import { createKhalijaAuthHandlers } from "./auth-handlers.js";
import { createKhalijaBusinessHandlers } from "./business-handlers.js";
import { createKhalijaBookingHandlers } from "./booking-handlers.js";
import { createKhalijaManagerBookingHandlers } from "./manager-booking-handlers.js";
import { createKhalijaAdminHandlers } from "./admin-handlers.js";
import { createKhalijaPublicHandlers } from "./public-handlers.js";

export function createKhalijaAuthApi({
  db = null,
  sendOtp,
  env = {},
  cryptoImpl = globalThis.crypto,
  clock = () => new Date()
} = {}) {
  const handlers = {
    ...createKhalijaAuthHandlers({ db, sendOtp, env, cryptoImpl, clock }),
    ...createKhalijaBusinessHandlers({ db, cryptoImpl, clock }),
    ...createKhalijaBookingHandlers({ db, cryptoImpl, clock }),
    // Override only manager booking-list reads with the dedicated role-aware handlers.
    // Booking status mutations remain supplied by booking-handlers.js.
    ...createKhalijaManagerBookingHandlers({ db, cryptoImpl, clock }),
    ...createKhalijaAdminHandlers({ db, cryptoImpl, clock }),
    ...createKhalijaPublicHandlers({ db, cryptoImpl, clock })
  };
  return createKhalijaApi({ db, handlers });
}
