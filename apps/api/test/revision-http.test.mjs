import test from "node:test";
import { exerciseRevisionHttp } from "./revision-http-cases.mjs";
test("US-004 revision HTTP boundary and memory round trip", () => exerciseRevisionHttp(null));
