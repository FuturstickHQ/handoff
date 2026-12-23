import QRCode from "qrcode";

/**
 * Renders a pairing URL as a PNG data URL. The QR is always drawn dark-on-light
 * so it stays scannable in both themes.
 */
export async function renderQrDataUrl(text: string): Promise<string> {
  return QRCode.toDataURL(text, {
    errorCorrectionLevel: "M",
    margin: 2,
    width: 640,
    color: { dark: "#0b1117ff", light: "#ffffffff" },
  });
}
