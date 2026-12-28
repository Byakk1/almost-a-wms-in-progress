import React from 'react';
import { ReloadOutlined, WarningOutlined } from '@ant-design/icons';

export interface ErrorBoundaryProps {
  scope?: 'root' | 'tab';
  tabTitle?: string;
  resetKey?: string | number;
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  retryEpoch: number;
}

/**
 * PRD-404: Crash containment boundary styled strictly with Cherry WMS V4 theme CSS variables
 * so both Light (Deep Navy) and Dark (Cherry Magenta) themes remain consistent.
 */
export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
    retryEpoch: 0,
  };

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return {
      hasError: true,
      errorMessage: error?.message || 'Unexpected rendering error',
    };
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, errorMessage: '' });
    }
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    // Keep lightweight console diagnostics for support/troubleshooting
    console.error(`[ErrorBoundary:${this.props.scope ?? 'tab'}]`, error, info.componentStack);
  }

  handleRetry = (): void => {
    this.setState((prev) => ({
      hasError: false,
      errorMessage: '',
      retryEpoch: prev.retryEpoch + 1,
    }));
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return <React.Fragment key={this.state.retryEpoch}>{this.props.children}</React.Fragment>;
    }

    const isRoot = this.props.scope === 'root';
    return (
      <div
        className={
          isRoot
            ? 'flex min-h-[100dvh] items-center justify-center bg-v4-canvas p-6 text-v4-ink'
            : 'flex min-h-[320px] items-center justify-center p-6'
        }
      >
        <div className="v4-card w-full max-w-[480px] p-7 text-center space-y-4">
          <div
            className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl"
            style={{ backgroundColor: 'var(--status-red-bg)', color: 'var(--status-red)' }}
          >
            <WarningOutlined className="text-xl" />
          </div>
          <div className="space-y-1.5">
            <h2 className="m-0 text-[17px] font-bold text-v4-heading">
              {isRoot
                ? 'Application encountered an error / 页面渲染异常'
                : `${this.props.tabTitle ? `${this.props.tabTitle} · ` : ''}Tab Crashed / 标签页加载异常`}
            </h2>
            <p className="m-0 text-[12.5px] text-v4-muted break-words">
              {this.state.errorMessage || 'An unexpected error occurred while rendering this view.'}
            </p>
          </div>
          <div className="flex items-center justify-center gap-2.5 pt-1">
            <button type="button" onClick={this.handleRetry} className="v4-btn-primary h-9 px-4">
              <ReloadOutlined />
              <span>{isRoot ? 'Try Again / 重试' : 'Reload Tab / 重试标签页'}</span>
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="v4-btn-ghost h-9 px-4"
            >
              <span>Refresh Page / 刷新整页</span>
            </button>
          </div>
        </div>
      </div>
    );
  }
}

export default ErrorBoundary;
