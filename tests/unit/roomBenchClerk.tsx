/** Signed in as whoever ?who= says, for roomBench.ts. */
import type { ReactNode } from "react";

const id = () => new URLSearchParams(location.search).get("who") ?? "someone";
const name = () => new URLSearchParams(location.search).get("name") ?? "Someone Here";
const user = {
  id: id(),
  firstName: name().split(" ")[0],
  lastName: name().split(" ").slice(1).join(" "),
  username: null,
  fullName: name(),
  publicMetadata: {},
  unsafeMetadata: {},
  primaryEmailAddress: null,
  emailAddresses: [],
  imageUrl: "",
  reload: async () => {},
};
export const useUser = () => ({ isLoaded: true, isSignedIn: true, user });
export const useAuth = () => ({ isLoaded: true, isSignedIn: true, userId: user.id, getToken: async () => "t", signOut: async () => {} });
export const useClerk = () => ({ signOut: async () => {}, openSignIn: () => {} });
export const useSession = () => ({ isLoaded: true, session: null });
const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
export const SignedIn = Pass;
export const ClerkProvider = Pass;
export const SignedOut = () => null;
export const UserButton = () => null;
export const SignInButton = Pass;
export const RedirectToSignIn = () => null;
