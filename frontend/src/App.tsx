import { useEffect, useState } from 'react';
import apiRequest from './api/client';

const messages = {
  checking: 'Checking API availability…',
  available: 'API is available.',
  unavailable: 'API is unavailable. Check that the backend is running and reload.',
};

export default function App() {
  const [health, setHealth] = useState<keyof typeof messages>('checking');

  useEffect(() => {
    const controller = new AbortController();

    void apiRequest<{ status: 'ok' }>('/api/health', { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) {
          setHealth(result?.status === 'ok' ? 'available' : 'unavailable');
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setHealth('unavailable');
        }
      });

    return () => controller.abort();
  }, []);

  return (
    <main>
      <p className="eyebrow">Development preview</p>
      <h1>Smart Inventory</h1>
      <p>Inventory and expiry management</p>
      <p role="status">{messages[health]}</p>
    </main>
  );
}
