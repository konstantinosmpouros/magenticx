import * as React from "react";
import { ChevronLeft, ChevronRight, MoreHorizontal } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";
import { buttonVariants } from "@/shared/ui/button";

/**
 * shadcn/ui Pagination, made ours: the page links are buttons (our lists page
 * through router state, not anchors), the sizes are compact (h-8, 13px, a
 * rounded-full pill like the rest of Plugins) and every colour is a semantic
 * token. `touch-hit` from the button base keeps a 44px hit area on touch.
 */

const Pagination = ({ className, ...props }: React.ComponentProps<"nav">) => {
  const { t } = useTranslation("common");
  return (
    <nav
      aria-label={t("pagination.pages")}
      className={cn("mx-auto flex w-full justify-center", className)}
      {...props}
    />
  );
};
Pagination.displayName = "Pagination";

const PaginationContent = React.forwardRef<HTMLUListElement, React.ComponentProps<"ul">>(({ className, ...props }, ref) => (
  <ul ref={ref} className={cn("flex flex-row items-center gap-1", className)} {...props} />
));
PaginationContent.displayName = "PaginationContent";

const PaginationItem = React.forwardRef<HTMLLIElement, React.ComponentProps<"li">>(({ className, ...props }, ref) => (
  <li ref={ref} className={cn("", className)} {...props} />
));
PaginationItem.displayName = "PaginationItem";

type PaginationLinkProps = { isActive?: boolean } & React.ComponentProps<"button">;

const PaginationLink = ({ className, isActive, type = "button", ...props }: PaginationLinkProps) => (
  <button
    type={type}
    aria-current={isActive ? "page" : undefined}
    className={cn(
      buttonVariants({ variant: isActive ? "outline" : "ghost" }),
      "h-8 min-w-8 rounded-full px-2.5 text-[13px] tabular-nums",
      isActive ? "border-border/70 font-semibold text-foreground" : "text-muted-foreground hover:text-foreground",
      className,
    )}
    {...props}
  />
);
PaginationLink.displayName = "PaginationLink";

const PaginationPrevious = ({ className, ...props }: React.ComponentProps<typeof PaginationLink>) => {
  const { t } = useTranslation("common");
  return (
    <PaginationLink aria-label={t("pagination.previousPage")} className={cn("gap-1 pl-2", className)} {...props}>
      <ChevronLeft aria-hidden />
      <span>{t("pagination.previous")}</span>
    </PaginationLink>
  );
};
PaginationPrevious.displayName = "PaginationPrevious";

const PaginationNext = ({ className, ...props }: React.ComponentProps<typeof PaginationLink>) => {
  const { t } = useTranslation("common");
  return (
    <PaginationLink aria-label={t("pagination.nextPage")} className={cn("gap-1 pr-2", className)} {...props}>
      <span>{t("pagination.next")}</span>
      <ChevronRight aria-hidden />
    </PaginationLink>
  );
};
PaginationNext.displayName = "PaginationNext";

const PaginationEllipsis = ({ className, ...props }: React.ComponentProps<"span">) => (
  <span aria-hidden className={cn("flex h-8 w-6 items-center justify-center text-muted-foreground", className)} {...props}>
    <MoreHorizontal className="h-4 w-4" />
  </span>
);
PaginationEllipsis.displayName = "PaginationEllipsis";

export {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
};
