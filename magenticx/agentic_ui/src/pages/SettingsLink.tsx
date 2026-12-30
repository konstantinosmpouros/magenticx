/**
 * `/settings/:section`, opened on its own: a new tab, or a link of the mobile
 * app to a page it does not have. Settings is a panel over the chat, so this
 * goes to the chat and opens it there. A section that does not exist opens
 * General (`resolveSettingsTab`).
 */
import { useEffect } from "react";
import { useNavigate, useParams } from "react-router-dom";

import { requestOpenSettings } from "@/shared/lib/consts";

export default function SettingsLink() {
  const { section = "general" } = useParams<{ section: string }>();
  const navigate = useNavigate();
  useEffect(() => {
    // The chat first: a section that moved to Plugins then goes on to its page.
    navigate("/", { replace: true });
    requestOpenSettings(section);
  }, [navigate, section]);
  return null;
}
