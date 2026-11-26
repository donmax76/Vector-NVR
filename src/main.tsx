import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

interface ErrorBoundaryState {
  error: Error | null;
}

class RootErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="min-h-screen bg-[#0A0D12] text-[#E6ECF5] flex items-center justify-center p-6">
          <div className="max-w-lg w-full bg-[#11161F] border border-[#222C3D] rounded-lg p-6 space-y-4">
            <h1 className="text-base font-semibold text-white">
              Ошибка отображения интерфейса Vektor NVR
            </h1>
            <pre className="text-xs font-mono text-[#FCA5A5] bg-[#0A0D12] border border-[#222C3D] rounded p-3 overflow-x-auto whitespace-pre-wrap break-words">
              {this.state.error.stack || this.state.error.message}
            </pre>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 text-xs font-semibold bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-md"
            >
              Перезагрузить интерфейс
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById('root')!).render(
  <RootErrorBoundary>
    <App />
  </RootErrorBoundary>
);
