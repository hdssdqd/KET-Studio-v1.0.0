export type QuestionStatus = 'draft' | 'queued' | 'generating' | 'ready' | 'failed';
export type Question = {
  id: string;
  source: string;
  rawText: string;
  stem: string;
  options: { A: string; B: string; C: string; D: string };
  answer: string;
  explanation: string;
  questionType: string;
  status: QuestionStatus;
  teaching?: TeachingContent;
  error?: string;
};
export type TeachingContent = {
  intro: string;
  explanation: string;
  options: { A: string; B: string; C: string; D: string };
  answerReveal: string;
  cards: { kind: string; title: string; content: string }[];
  script: string;
  videoScript?: string;
  estimatedSeconds: number;
};
export type StoredProject = {
  id: string;
  updatedAt: number;
  questions: Question[];
  files: { id?: string; name: string; size: number; status: string }[];
};
