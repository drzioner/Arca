import { PageSkeleton } from "@/components/clear/page-skeleton";

// Instant loading fallback: a dynamic route without one is never prefetched, so a
// tab tap waits for the server with nothing on screen (see guides/prefetching.md).
export default function Loading() {
  return <PageSkeleton />;
}
