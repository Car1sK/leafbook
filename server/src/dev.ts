// Deliberately grant the separate UI origin only to the development server.
process.env.STUDY_BOOK_WEB_PORT ||= '5173';
await import('./index.js');
export {};
