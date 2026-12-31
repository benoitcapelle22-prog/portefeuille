import { RouterProvider } from 'react-router';
import { router } from './routes';
import { AuthGate } from './components/AuthGate';
import { Toaster } from './components/ui/sonner';
import { ConfirmDialogHost } from './components/ConfirmDialogHost';
import '../styles/index.css';

export default function App() {
  return (
    <>
      <AuthGate>
        <RouterProvider router={router} />
      </AuthGate>
      <Toaster position="top-right" richColors />
      <ConfirmDialogHost />
    </>
  );
}
