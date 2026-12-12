// KHALIJA ONLY: compose the isolated auth handlers with the isolated API router.
// This module is testable but intentionally not imported by worker.js.
import { createKhalijaApi } from "./api.js";
import { createKhalijaAuthHandlers } from "./auth-handlers.js";
import { createKhalijaBusinessHandlers } from "./business-handlers.js";
import { createKhalijaBookingHandlers } from "./booking-handlers.js";
import { createKhalijaManagerBookingHandlers } from "./manager-booking-handlers.js";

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
    ...createKhalijaManagerBookingHandlers({ db, cryptoImpl, clock })
  };
  return createKhalijaApi({ db, handlers });
}
