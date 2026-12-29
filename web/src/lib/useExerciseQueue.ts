import { useEffect, useRef, useState } from 'react';
import type { Book, Chapter, ChapterOutlinePart } from '../types';
import { groupedExercises } from './tree';

// Keep a connection free for reading, refreshing progress and asking questions.
const maxParallel = 5;
type Job = {
  chapterId: string;
  outline: string;
  part: ChapterOutlinePart;
  controller?: AbortController;
};

type Start = (chapter: Chapter, part: ChapterOutlinePart, controller: AbortController) => Promise<void>;

export function useExerciseQueue(book: Book, start: Start) {
  // Reserve by part before the server has a node ID. Only this book's
  // workspace owns these requests, including those waiting for a slot.
  const jobs = useRef<Job[]>([]);
  const [snapshot, setSnapshot] = useState<Job[]>([]);
  function publish() {
    setSnapshot(jobs.current.map(job => ({...job})));
  }
  function remove(job: Job) {
    const i = jobs.current.indexOf(job);
    if (i < 0) return;
    jobs.current.splice(i, 1);
    publish();
  }
  function add(chapter: Chapter, parts: ChapterOutlinePart[]) {
    for (const part of parts) {
      if (jobs.current.some(job => job.chapterId === chapter.id && job.part.id === part.id)) continue;
      jobs.current.push({chapterId: chapter.id, outline: chapter.outline!.createdAt, part});
    }
    publish();
  }
  function cancel(chapterId: string, partId: string) {
    const job = jobs.current.find(job => job.chapterId === chapterId && job.part.id === partId);
    if (job?.controller) job.controller.abort();
    else if (job) remove(job);
  }
  function cancelQueued(chapterId: string) {
    jobs.current = jobs.current.filter(job => job.chapterId !== chapterId || job.controller);
    publish();
  }

  useEffect(() => () => {
    for (const job of jobs.current) job.controller?.abort();
    jobs.current = [];
  }, []);

  useEffect(() => {
    if (!jobs.current.some(job => !job.controller)) return;
    let slots = maxParallel - jobs.current.filter(job => job.controller).length;
    if (slots <= 0 && book.learningMode === 'review') return;
    for (const chapter of book.chapters) {
      if (!groupedExercises(chapter)) continue;
      for (const p of chapter.outline!.parts) {
        const n = p.nodeId && chapter.nodes[p.nodeId];
        if (n && (n.generationToken || n.status === 'streaming') &&
            !jobs.current.some(job => job.chapterId === chapter.id && job.part.id === p.id && job.controller)) slots--;
      }
    }
    let changed = false;
    for (const job of [...jobs.current]) {
      if (job.controller) continue;
      const chapter = book.chapters.find(ch => ch.id === job.chapterId);
      const part = chapter?.outline?.parts.find(p => p.id === job.part.id);
      const node = part?.nodeId && chapter?.nodes[part.nodeId];
      if (book.learningMode !== 'review' || !chapter || chapter.archived || !part?.exercise ||
          chapter.outline?.createdAt !== job.outline || part.nodeId !== job.part.nodeId ||
          JSON.stringify(part.exercise) !== JSON.stringify(job.part.exercise) ||
          (node && (node.status !== 'error' || node.generationToken))) {
        remove(job);
        continue;
      }
      if (slots <= 0) continue;
      slots--;
      job.controller = new AbortController();
      changed = true;
      void start(chapter, part, job.controller).finally(() => remove(job));
    }
    if (changed) publish();
  }, [book, snapshot, start]);

  return { jobs:snapshot, add, cancel, cancelQueued };
}
