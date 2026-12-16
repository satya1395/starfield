import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@starfield/ui";
import { LogOut, UserRound } from "lucide-react";

/**
 * The avatar at the right end of the top bar. Who you are, where your own settings live, and
 * sign out.
 */
export function UserMenu({
  name,
  email,
  initials,
  role,
  onProfile,
  onSignOut,
}: {
  name: string;
  email: string;
  initials: string;
  role: string;
  onProfile: () => void;
  onSignOut: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`${name} · account menu`}
          className="ml-1 flex size-7 shrink-0 items-center justify-center rounded-full bg-sidebar-avatar text-xs font-bold text-sidebar-fg-strong outline-offset-2 hover:outline-2 hover:outline-border-strong focus-visible:outline-2 focus-visible:outline-ring"
        >
          {initials}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[240px]">
        <div className="px-2 pt-1.5 pb-2">
          <div className="truncate font-semibold">{name}</div>
          <div className="truncate text-xs text-fg-subtle">
            {email} · {role}
          </div>
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onProfile}>
          <UserRound className="size-4" aria-hidden /> Profile settings
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onSignOut}>
          <LogOut className="size-4" aria-hidden /> Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
