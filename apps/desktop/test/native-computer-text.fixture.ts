// Both literal backslash sequences and real controls must survive every boundary.
export const specialText = [
  `I'm ready. It's "Kite" — 中文 😀`,
  String.raw`C:\new\test.txt | \n | \t | \\`,
  "const name = 'Kite';\t制表符",
].join('\n');
export const expectedDocument = '47 + 38 = 85\n' + specialText;
