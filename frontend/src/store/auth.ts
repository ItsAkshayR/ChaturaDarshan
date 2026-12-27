import { create } from 'zustand';
import { api, AuthUser, TrustedProfile } from '../lib/api';

interface AuthState {
  loading: boolean;
  setupRequired: boolean;
  user: AuthUser | null;
  trustedProfiles: TrustedProfile[];
  refresh: () => Promise<void>;
  setUser: (user: AuthUser | null) => void;
  logout: () => Promise<void>;
}

export const useAuthStore = create<AuthState>((set) => ({
  loading: true,
  setupRequired: false,
  user: null,
  trustedProfiles: [],
  refresh: async () => {
    try {
      const status = await api.authStatus();
      set({
        loading: false,
        setupRequired: status.setup_required,
        user: status.user,
        trustedProfiles: status.trusted_profiles || [],
      });
    } catch {
      set({ loading: false });
    }
  },
  setUser: (user) => set({ user, setupRequired: false }),
  logout: async () => {
    await api.logout();
    const status = await api.authStatus();
    set({
      user: null,
      setupRequired: status.setup_required,
      trustedProfiles: status.trusted_profiles || [],
    });
  },
}));
