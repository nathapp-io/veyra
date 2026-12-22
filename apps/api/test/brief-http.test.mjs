import test from "node:test";
import { exerciseBriefHttp } from "./brief-http-cases.mjs";
test("US-004 brief HTTP boundary in memory", () => exerciseBriefHttp(null));
