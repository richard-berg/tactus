import { Component, type ReactNode } from 'react';
import { I18nProvider, type Messages } from '../i18n/I18nProvider.tsx';
import { ErrorPage } from '../routes/ErrorPage.tsx';

// Keep a localized fallback even if one of the root providers failed.
export class ErrorBoundary extends Component<{
  children: ReactNode;
  locale: string;
  messages: Messages;
}> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <I18nProvider locale={this.props.locale} messages={this.props.messages}>
        <ErrorPage />
      </I18nProvider>
    );
  }
}
