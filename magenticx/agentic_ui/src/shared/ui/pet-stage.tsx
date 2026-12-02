/*
 * Built from scratch: no ready-made component stages a character. The stage
 * is the box a pet plays in: the pet inside a travel wrapper (scenes move the
 * whole pet with it), the scene props on top, and the channels the pet-motion
 * engine writes (shared/hooks/usePetStage.ts, styles/pet-motion.css).
 */
import type { ReactNode, RefObject } from "react";

import type { PetStageHandle } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { PetProps } from "@/shared/ui/pet-props";

type PetStageProps = {
  stageRef: RefObject<HTMLDivElement>;
  /** From usePetStage: hover and the pointer handlers. */
  hover: boolean;
  handlers: PetStageHandle["handlers"];
  className?: string;
  /** The pet, sized to fill the stage. */
  children: ReactNode;
};

/**
 * A pet's stage: sized by `className`, it takes the pointer (hover, click)
 * even inside a container that doesn't, and stays decorative for assistive
 * tech (the pet carries its own label, if any).
 */
export function PetStage({ stageRef, hover, handlers, className, children }: PetStageProps) {
  return (
    <div ref={stageRef} className={cn("pet-stage", className)} data-pet-hover={hover ? "" : undefined} {...handlers}>
      <div className="pet-travel" data-pet-part="travel">
        {children}
      </div>
      <PetProps />
    </div>
  );
}
