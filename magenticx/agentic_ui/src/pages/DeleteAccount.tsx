import { UserX } from "lucide-react";

import { LegalContactLink, LegalPage, type LegalSection } from "@/shared/ui/legal-page";

/**
 * How to delete an account (`/delete-account`), readable by anyone without
 * signing in. Google Play asks for this address in the listing of the mobile
 * app: it must name the app, put the steps first and say what is deleted, what
 * is kept and for how long. Keep it in step with
 * `docs/flows/account-deletion.md` and with Settings → Account.
 */

const sections: LegalSection[] = [
  {
    title: "How to Delete Your Account",
    body: "This works for the magenticX website and for the magenticX app for Android: they share one account. You do it yourself, in a browser on a phone or a computer.",
    steps: [
      "Open agents.magenticx.com and sign in with the account you want to delete.",
      "Open Settings and then Account. In the app, Settings → Account → Delete account brings you to the website.",
      "At the bottom of the page, choose Delete account.",
      "Sign in once more when you are asked, so that nobody else can do this for you.",
      "Type your email to confirm, and choose Delete my account.",
    ],
  },
  {
    title: "What Happens Next",
    body: "You are signed out on every device at once. For 14 days nothing is deleted yet: your account is paused, nothing runs in it and your shared links are hidden. If you change your mind, sign in during those days and choose Cancel deletion. You can also download a copy of your data there. After the 14 days the deletion is permanent and cannot be undone.",
  },
  {
    title: "What Is Deleted",
    body: "Everything in your account: your profile, your conversations with their messages and files, your own agents, skills and memories, your workflows and scheduled tasks, your shared links and settings, and the keys and connections you saved for other services.",
  },
  {
    title: "What Is Kept, and for How Long",
    body: "The technical records we use to find problems, which include the messages involved, expire within 30 days of the activity they describe. The logs of our web servers contain IP addresses and are deleted automatically, most within about a month, some error logs after a few months. We keep a note that a deletion took place, with its dates and amounts, without your name, email or content. If someone saved a copy of a conversation you shared, that copy is theirs and stays with them.",
  },
  {
    title: "Deleting Only Some of Your Data",
    body: "You do not have to delete your account to delete your data. You can delete any conversation, together with its files, from its menu in the app or on the website. It is removed at once and cannot be undone.",
  },
];

export default function DeleteAccount() {
  return (
    <LegalPage
      icon={<UserX size={18} />}
      title="Delete Account"
      heading="Delete your magenticX account"
      intro="How to delete your magenticX account and its data, what is removed and what is kept."
      lastUpdated="December 2026"
      version="v1.0"
      idPrefix="da"
      sections={sections}
      footer={
        <>
          You cannot sign in any more? Write to <LegalContactLink /> and we will delete your account
          for you.
        </>
      }
    />
  );
}
