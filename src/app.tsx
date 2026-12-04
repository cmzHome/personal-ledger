import { Routes, Route } from 'react-router-dom';
import { Layout } from '@/components/Layout';
import { AuthGate } from '@/components/AuthGate';
import HomePage from '@/pages/HomePage/HomePage';
import NotFoundPage from '@/pages/NotFoundPage/NotFoundPage';
import PricesPage from '@/pages/PricesPage';
import TradesPage from '@/pages/TradesPage';

export default function App() {
  return (
    <AuthGate><Routes>
      <Route element={<Layout />}>
        <Route index element={<HomePage />} />
        <Route path="prices" element={<PricesPage />} />
        <Route path="trades" element={<TradesPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes></AuthGate>
  );
}
