import { useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { useAuthStore } from './store/auth';
import { SetupPage } from './pages/SetupPage';
import { LoginPage } from './pages/LoginPage';
import { OnboardingPage } from './pages/OnboardingPage';
import { Layout } from './components/Layout';
import { LibraryPage } from './pages/LibraryPage';
import { DownloadsPage } from './pages/DownloadsPage';
import { SettingsPage } from './pages/SettingsPage';
import { PlayerPage } from './pages/PlayerPage';

export function App() {
  const { loading, setupRequired, user, refresh } = useAuthStore();

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const theme = user?.theme || 'dark';
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [user?.theme]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-zinc-950 text-sm text-zinc-400">
        Loading ChaturaDarshan…
      </div>
    );
  }

  if (setupRequired) {
    return <SetupPage />;
  }

  if (!user) {
    return <LoginPage />;
  }

  // Mandatory first-login filter preferences wizard
  if (!user.onboarding_completed) {
    return <OnboardingPage />;
  }

  return (
    <BrowserRouter>
      <Routes>
        <Route element={<Layout />}>
          <Route path="/" element={<LibraryPage />} />
          <Route path="/downloads" element={<DownloadsPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/play/:id" element={<PlayerPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
