import type { Metadata } from "next";
import SessionManager from "@/components/SessionManager";
import CallAlertsButton from "@/components/notifications/CallAlertsButton";
import YourData from "@/components/account/YourData";
import NotificationPrefs from "@/components/notifications/NotificationPrefs";
import { BRAND } from "@/lib/brand";

export const metadata: Metadata = {
  title: `Account & security — ${BRAND.name}`,
};

export const dynamic = "force-dynamic";

export default function SettingsPage() {
  return (
    <div className="mx-auto max-w-3xl px-4 sm:px-6 py-10">
      <header className="mb-8">
        <h1 className="text-2xl font-semibold tracking-tight text-cyan-100">
          Account &amp; security
        </h1>
        <p className="mt-1 text-sm text-zinc-400">
          Manage where you&apos;re signed in.
        </p>
      </header>

      <section id="security" className="scroll-mt-20 space-y-4">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-zinc-500">Security</p>
          <h2 className="text-lg font-medium text-cyan-100">Device sessions</h2>
          <p className="mt-1 text-sm text-zinc-400">
            Your account stays signed in on one device at a time: signing in somewhere new
            signs out the others, unless you allow several below. The app and the browser on
            your phone can both stay signed in. If you see a device you don&apos;t recognise,
            sign it out and change your password.
          </p>
        </div>

        <SessionManager />
      </section>

      <section className="mt-10 space-y-4">
        <div>
          <h2 className="text-lg font-medium text-cyan-100">Call alerts</h2>
          <p className="mt-1 text-sm text-zinc-400">
            Notifications on this device when a group meeting starts, changes or you&apos;re invited.
            Turn them on in each browser you use.
          </p>
        </div>
        <CallAlertsButton />
      </section>

      <section id="notifications" className="mt-10 scroll-mt-20 space-y-4">
        <div>
          <h2 className="text-lg font-medium text-cyan-100">Notifications</h2>
          <p className="mt-1 text-sm text-zinc-400">
            Choose which optional messages you get from {BRAND.name}, and where.
          </p>
        </div>
        <NotificationPrefs />
      </section>

      <section className="mt-10 space-y-4">
        <div>
          <h2 className="text-lg font-medium text-cyan-100">Your data</h2>
          <p className="mt-1 text-sm text-zinc-400">
            Get a copy of what {BRAND.name} keeps about you, or delete your account.
          </p>
        </div>
        <YourData />
      </section>
    </div>
  );
}
