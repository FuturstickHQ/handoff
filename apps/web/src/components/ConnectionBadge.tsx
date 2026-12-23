import type { LinkState } from "../lib/webrtc";
import type { ConnectionInfo, SignalingState } from "../stores/sessionStore";
import { IconGlobe, IconLock, IconRetry, IconZap } from "./icons";
import { Badge, Spinner, cx, type BadgeTone } from "./ui";

export interface ConnectionBadgeProps {
  connection: ConnectionInfo;
  signaling: SignalingState;
  className?: string;
}

interface BadgeDescriptor {
  tone: BadgeTone;
  label: string;
  icon: React.ReactNode;
  title: string;
}

function describe(connection: ConnectionInfo): BadgeDescriptor {
  if (connection.channelOpen) {
    if (connection.path === "direct") {
      return {
        tone: "ok",
        label: "Direct P2P",
        icon: <IconZap className="text-[0.95em]" />,
        title: "WebRTC statistics confirm a direct, encrypted connection between the two devices.",
      };
    }
    if (connection.path === "relay") {
      return {
        tone: "violet",
        label: "Relay (TURN)",
        icon: <IconGlobe className="text-[0.95em]" />,
        title:
          "A direct path is blocked on this network, so traffic is relayed through a TURN server. It stays encrypted between the two devices.",
      };
    }
    return {
      tone: "accent",
      label: "Connected",
      icon: <IconLock className="text-[0.95em]" />,
      title: "The encrypted data channel is open. Checking whether the path is direct or relayed…",
    };
  }
  const link: LinkState = connection.link;
  if (link === "failed" || link === "closed" || link === "disconnected") {
    return {
      tone: "warn",
      label: "Reconnecting…",
      icon: <IconRetry className="text-[0.95em]" />,
      title: "The peer-to-peer connection dropped. FOSI Drop is re-establishing it automatically.",
    };
  }
  return {
    tone: "neutral",
    label: "Connecting…",
    icon: <Spinner className="h-3.5 w-3.5" />,
    title: "Negotiating an encrypted peer-to-peer connection.",
  };
}

export function ConnectionBadge({ connection, signaling, className }: ConnectionBadgeProps) {
  const descriptor = describe(connection);
  return (
    <span className={cx("inline-flex flex-wrap items-center gap-2", className)}>
      <span title={descriptor.title}>
        <Badge tone={descriptor.tone} dot={descriptor.tone === "ok" || descriptor.tone === "violet"}>
          {descriptor.icon}
          {descriptor.label}
        </Badge>
      </span>
      {connection.channelOpen && connection.path === "unknown" && (
        <span className="text-xs text-faint">Checking path…</span>
      )}
      {connection.channelOpen && (signaling === "reconnecting" || signaling === "disconnected") && (
        <Badge tone="warn" title="The signaling server connection dropped. The existing peer-to-peer channel keeps working, and signaling reconnects automatically.">
          Signaling reconnecting
        </Badge>
      )}
    </span>
  );
}
