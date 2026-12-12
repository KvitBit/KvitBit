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

interface RefreshDepth {
  readonly requested: number;
  readonly completed: number;
}

const beginRefresh = (session: {
  readonly loadedPages: number;
  readonly refresh: RefreshDepth | null;
  readonly page: { readonly status: string };
}): RefreshDepth => ({
  completed: session.refresh?.completed ?? session.loadedPages,
  requested:
    session.refresh?.requested ??
    session.loadedPages + Number(session.page.status === "loading_more"),
});

export const loadedPageCount = { update: updateLoadedPageCount, beginRefresh } as const;
