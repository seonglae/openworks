import { createContext } from "react";

// Local development and the demo can skip Clerk even when a publishable key is set.
export const ClerkEnabledContext = createContext(false);
