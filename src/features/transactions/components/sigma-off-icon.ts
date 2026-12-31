import { createLucideIcon } from "lucide-react";

// lucide has no sigma-off; this is its Sigma path with the diagonal slash of its other `*-off` icons.
export const SigmaOff = createLucideIcon({
  name: "sigma-off",
  node: [
    ["path", {
      d: "M18 7V5a1 1 0 0 0-1-1H6.5a.5.5 0 0 0-.4.8l4.5 6a2 2 0 0 1 0 2.4l-4.5 6a.5.5 0 0 0 .4.8H17a1 1 0 0 0 1-1v-2",
      key: "sigma"
    }],
    ["path", {
      d: "m2 2 20 20",
      key: "slash"
    }]
  ]
});
