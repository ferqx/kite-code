export type SlidePin = {
  x: number;
  y: number;
  text: string;
  source?: string;
  author?: string;
  replies?: { author?: string; text: string }[];
};
