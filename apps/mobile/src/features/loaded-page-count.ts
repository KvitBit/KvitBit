export type LoadedPageCountUpdate =
  | { readonly _tag: "FirstPage" }
  | { readonly _tag: "AppendPage" }
  | { readonly _tag: "Replay"; readonly pages: number };

const updateLoadedPageCount = (loadedPages: number, update: LoadedPageCountUpdate): number => {
  switch (update._tag) {
    case "FirstPage":
      return 1;
    case "AppendPage":
      return loadedPages + 1;
    case "Replay":
      return update.pages;
  }
};

export const loadedPageCount = { update: updateLoadedPageCount } as const;
