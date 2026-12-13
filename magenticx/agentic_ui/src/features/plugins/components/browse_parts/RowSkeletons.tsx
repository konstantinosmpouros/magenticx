import { Skeleton } from "@/shared/ui/skeleton";

/** Placeholder rows in the compact rows' own shape, while a list loads (hidden from the fit count). */
export function RowSkeletons({ count = 6 }: { count?: number }) {
  return (
    <>
      {Array.from({ length: count }, (_, row) => (
        <li key={row} aria-hidden="true" className="flex items-center gap-3 px-2 py-2">
          <Skeleton className="h-10 w-10 shrink-0 rounded-xl" />
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton className="h-3.5 w-32" />
            <Skeleton className="h-3 w-2/3" />
          </div>
        </li>
      ))}
    </>
  );
}
