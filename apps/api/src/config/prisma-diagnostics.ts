import { Debug } from "@prisma/debug";

// Prisma's client and pg adapter share this debug filter and cache enabled
// namespaces at module load. Install it before importing either: client calls,
// generated requests and adapter queries include private arguments even on
// failure. Retain only engine lifecycle diagnostics when already requested.
const engine = "prisma:client:clientEngine";
Debug.enable(Debug.enabled(engine) ? engine : "");
