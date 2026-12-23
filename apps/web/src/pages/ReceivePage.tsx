import { Navigate } from "react-router-dom";

/**
 * Legacy/alias route: "Receive files" opens a host session where the other
 * device is the sender. Pairing UI lives at /pair?intent=receive.
 */
export function ReceivePage() {
  return <Navigate to="/pair?intent=receive" replace />;
}
