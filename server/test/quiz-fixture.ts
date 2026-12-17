import { hashQuizQuestion } from '../src/shared/quiz.js';

export function questionFixture(questionText: string, options: string[], correctIndex: number, explanation = '') {
  return { questionText, options, correctIndex, explanation, questionHash: hashQuizQuestion(questionText, options) };
}

// Install the test questions in the answer before submitting any learner choices.
export function quizMarkdown(...items: Array<ReturnType<typeof questionFixture>>) {
  return (
    '\n\n```quiz\n' +
    JSON.stringify(
      items.map(({ questionText, options, correctIndex, explanation }) => ({
        question: questionText,
        options,
        answer: correctIndex,
        explanation,
      })),
    ) +
    '\n```'
  );
}
