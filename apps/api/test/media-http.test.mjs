import test from "node:test";
import { exerciseMediaHttp } from "./media-http-cases.mjs";
test("US-004 media HTTP routes on the memory store", () => exerciseMediaHttp(null));
