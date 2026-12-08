// Vite inlines the stylesheet as a string, so the walk treats it as a leaf even though no such file exists.
import css from "../feature/view.css?inline";

export const styles = (): string => css;
