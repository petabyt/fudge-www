import { h } from "preact";
import backIcon from "@material-symbols/svg-400/sharp/arrow_back.svg?raw";

interface Props {
    title: string;
    /** In-app back (history-based). */
    onBack?: () => void;
    /** Exit link (e.g. back to the main site) when there is no in-app
     * history to return to. */
    href?: string;
}

/** Android-style action bar: square back button left of the page title. */
export function ActionBar({ title, onBack, href }: Props) {
    const arrow = (
        <span
            class="app-actionbar-icon"
            dangerouslySetInnerHTML={{ __html: backIcon }}
        />
    );
    return (
        <div class="app-actionbar">
            {href ? (
                <a
                    class="app-icon-btn app-actionbar-back"
                    href={href}
                    aria-label="Back"
                >
                    {arrow}
                </a>
            ) : (
                <button
                    type="button"
                    class="app-icon-btn app-actionbar-back"
                    aria-label="Back"
                    onClick={onBack}
                >
                    {arrow}
                </button>
            )}
            <h1>{title}</h1>
        </div>
    );
}
