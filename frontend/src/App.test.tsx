import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import App from './App';

describe('DOMAIN EXPANSION App shell and navigation', () => {
  beforeEach(() => {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        let body: Record<string, unknown> = {
          status: 'ready',
          project: 'DOMAIN EXPANSION',
          stats: { claims_total: 22, current: 13, disputed: 2, superseded: 4, warning: 2, quarantined: 1, open_reviews: 6 },
          nodes: [],
          edges: [],
          decisions: [],
          reviews: [],
          claims_by_id: {},
          sources: [],
          entities: [],
          attributes: [],
          policies: [],
          scenarios: [],
          lanes: [],
          slot_answers: [],
          hindsight: [],
          datasets: [],
        };
        if (String(url).includes('/api/replay/run')) {
          body = { dataset_id: 'demo-12', description: 'Replay test', policies: {}, decision_matrix: [] };
        }
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve(body),
        });
      })
    );
  });

  it('renders DOMAIN EXPANSION branding and navigates across all 6 screens', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <App />
      </QueryClientProvider>
    );
    expect(screen.getByText('DOMAIN EXPANSION')).toBeTruthy();

    fireEvent.click(screen.getByText('Challenge'));
    expect(screen.getByText('INPUT AND EXTRACTION')).toBeTruthy();

    fireEvent.click(screen.getByText('Timeline'));
    expect(screen.getByText('What did we believe, and when?')).toBeTruthy();

    fireEvent.click(screen.getByText('Review'));
    expect(screen.getByText('Needs attention')).toBeTruthy();

    fireEvent.click(screen.getByText('Lab'));
    expect(screen.getByText('Same inputs, different rules')).toBeTruthy();

    fireEvent.click(screen.getByText('Explorer'));
    expect(screen.getByText('Mesh')).toBeTruthy();
    expect(screen.getByText('Cluster')).toBeTruthy();
    expect(screen.getByText('Memory')).toBeTruthy();
    expect(screen.getByText('3D')).toBeTruthy();
    fireEvent.click(screen.getByText('3D'));
    expect(screen.getByText('WebGL 3D')).toBeTruthy();
  });

  it('keeps Challenge observation textarea expanded and directly editable when toggling edit mode', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <App />
      </QueryClientProvider>
    );

    fireEvent.click(screen.getByText('Challenge'));
    const editBtn = screen.getByText('Edit text');
    fireEvent.click(editBtn);

    const textarea = screen.getByPlaceholderText('Enter an observation statement...') as HTMLTextAreaElement;
    expect(textarea.style.flexShrink).toBe('0');
    expect(textarea.style.minHeight).toBe('82px');

    fireEvent.change(textarea, { target: { value: 'Asha moved to Koramangala on 10 December 2026.' } });
    expect(textarea.value).toBe('Asha moved to Koramangala on 10 December 2026.');

    fireEvent.click(screen.getByText('Highlight view'));
    expect(screen.getByText('Edit text')).toBeTruthy();
  });
});
