/** next/navigation for roomBench.ts: where the page would go is kept, not followed. */
const router = {
  push: (u: string) => void ((window as unknown as { __went?: string }).__went = u),
  replace: (u: string) => void ((window as unknown as { __went?: string }).__went = u),
  refresh: () => {},
  back: () => {},
  prefetch: () => {},
};
const search = new URLSearchParams(location.search);
export const useRouter = () => router;
export const useSearchParams = () => search;
export const usePathname = () => location.pathname;
export const useParams = () => ({ name: location.pathname.split("/").pop() });
export const redirect = router.push;
export const notFound = () => {};
