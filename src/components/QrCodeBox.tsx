import React, {useEffect, useState} from 'react';
import QRCode from 'qrcode';

interface QrCodeBoxProps {
  value: string;
  size?: number;
}

export const QrCodeBox: React.FC<QrCodeBoxProps> = ({value, size = 148}) => {
  const [svgHtml, setSvgHtml] = useState<string>('');

  useEffect(() => {
    let cancelled = false;
    if (!value) {
      setSvgHtml('');
      return;
    }
    QRCode.toDataURL(
      value,
      {
        width: size,
        margin: 2,
        color: {
          dark: '#000000',
          light: '#FFFFFF',
        },
        errorCorrectionLevel: 'L',
      },
      (err, url) => {
        if (!cancelled && !err && url) {
          setSvgHtml(url);
        }
      }
    );
    return () => {
      cancelled = true;
    };
  }, [value, size]);

  if (!svgHtml) return null;

  return (
    <div className="inline-block border border-white bg-white p-1">
      <img
        src={svgHtml}
        alt="Pairing QR Code"
        width={size}
        height={size}
        className="block"
        referrerPolicy="no-referrer"
      />
    </div>
  );
};
