import { Suspense } from 'react';
import { lazyWithRetry } from '../../lib/lazyWithRetry';
import type { Race } from '../../types';

const eventCourseLazy = lazyWithRetry(() => import('./EventCourseRunnerPanel'));
const EventCourseRunnerPanel = eventCourseLazy.Component;

export interface LazyEventCourseRunnerPanelProps {
  race: Race;
  preferredDistance?: string;
  compact?: boolean;
}

/**
 * Code-splits MapLibre GL JS and course geometry (~1.2 MB) out of race lists,
 * Explore, My Passes, and Public Race Results until a course panel mounts.
 */
export default function LazyEventCourseRunnerPanel(props: LazyEventCourseRunnerPanelProps) {
  return (
    <Suspense fallback={null}>
      <EventCourseRunnerPanel {...props} />
    </Suspense>
  );
}
