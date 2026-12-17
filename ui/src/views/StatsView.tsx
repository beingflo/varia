import { createEffect, createResource, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { useRepo } from '../db/context';
import { buildCalendars, type HeatCell } from '../lib/heatmap';
import { signalViewReady } from '../lib/ready';

const CELL = 10;
const STEP = 13;
const LEFT = 24;
const TOP = 18;
const HEIGHT = TOP + 7 * STEP - 3;
const WEEKDAY_LABELS = [
  { row: 1, label: 'Mon' },
  { row: 3, label: 'Wed' },
  { row: 5, label: 'Fri' },
];
const LEVELS = [0, 1, 2, 3, 4];

/** Activity in the local op log as one GitHub-style calendar per year, newest first; read-only and live. */
export default function StatsView() {
  const repo = useRepo();
  const [activity, { refetch }] = createResource(() => ({}), () => repo.activity());
  const calendars = () => buildCalendars(activity() ?? []);
  const [tip, setTip] = createSignal<{ x: number; y: number; day: string; count: number }>();

  let signaled = false;
  let frame: number | undefined;
  createEffect(() => {
    if (activity() === undefined || signaled) return;
    signaled = true;
    frame = requestAnimationFrame(() => signalViewReady());
  });

  onMount(() => {
    const stop = repo.onChange?.(() => void refetch());
    onCleanup(() => {
      stop?.();
      if (frame !== undefined) cancelAnimationFrame(frame);
    });
  });

  return (
    <main class="page stats-page" aria-label="activity">
      <div class="stats-content">
        <h1 class="stats-title">activity</h1>
        <Show when={activity()}>
        <div class="heat-legend" aria-hidden="true">
          <span>less</span>
          <For each={LEVELS}>
            {(level) => <span class={`heat-cell level-${level}`} />}
          </For>
          <span>more</span>
        </div>
        <div class="stats-years">
          <For each={calendars()}>
          {(cal) => {
            const width = LEFT + cal.weeks.length * STEP - 3;
            const summary =
              cal.total === 0
                ? 'no activity'
                : `${cal.total} ${cal.total === 1 ? 'change' : 'changes'}`;
            return (
              <section class="stats-year" aria-label={`${cal.year} activity`}>
                <div class="stats-year-head">
                  <h2>{cal.year}</h2>
                  <span class="muted small">{summary}</span>
                </div>
                <div class="stats-scroll">
                  <svg
                    class="heatmap"
                    width={width}
                    height={HEIGHT}
                    viewBox={`0 0 ${width} ${HEIGHT}`}
                    role="img"
                    aria-label={`${cal.year} activity: ${summary}`}
                    onMouseMove={(event) => {
                      const rect = (event.target as Element).closest?.('rect[data-day]');
                      if (!rect) {
                        setTip(undefined);
                        return;
                      }
                      setTip({
                        x: event.clientX,
                        y: event.clientY,
                        day: rect.getAttribute('data-day') ?? '',
                        count: Number(rect.getAttribute('data-count') ?? 0),
                      });
                    }}
                    onMouseLeave={() => setTip(undefined)}
                  >
                    <For each={cal.months}>
                      {(month) => (
                        <text class="heat-month" x={LEFT + month.week * STEP} y={10}>
                          {month.label}
                        </text>
                      )}
                    </For>
                    <For each={WEEKDAY_LABELS}>
                      {(day) => (
                        <text class="heat-day" x={0} y={TOP + day.row * STEP + 9}>
                          {day.label}
                        </text>
                      )}
                    </For>
                    <For each={cal.weeks}>
                      {(week, col) => (
                        <For each={week}>
                          {(cell: HeatCell | null, row) =>
                            cell ? (
                              <rect
                                class={`heat-cell level-${cell.level}`}
                                data-day={cell.day}
                                data-count={cell.count}
                                data-level={cell.level}
                                x={LEFT + col() * STEP}
                                y={TOP + row() * STEP}
                                width={CELL}
                                height={CELL}
                                rx={2}
                              />
                            ) : null
                          }
                        </For>
                      )}
                    </For>
                  </svg>
                </div>
              </section>
            );
          }}
          </For>
        </div>
        </Show>
      </div>
      <Show when={tip()}>
        {(t) => (
          <div
            class="heat-tip"
            role="tooltip"
            style={{ left: `${t().x + 12}px`, top: `${t().y + 12}px` }}
          >
            {t().day}: {t().count} {t().count === 1 ? 'change' : 'changes'}
          </div>
        )}
      </Show>
    </main>
  );
}
