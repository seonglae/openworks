import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { Storage as BrowserStorage } from "happy-dom";
import { afterEach } from "vitest";

// Node 25 can supply an empty localStorage object in place of the DOM
// implementation when no storage file was specified.
if (typeof globalThis.localStorage?.clear !== "function") {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: new BrowserStorage(),
  });
}

// happy-dom keeps one document per file, so a component left mounted by one
// test is still in the tree for the next one's queries.
afterEach(cleanup);
