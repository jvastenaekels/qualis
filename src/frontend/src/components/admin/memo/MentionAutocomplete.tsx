import { useRef, useState } from 'react';
import { Textarea } from '@/components/ui/textarea';

interface ProjectMemberLite {
    user_id: number;
    display_name: string;
}

interface Props {
    value: string;
    onChange: (value: string, mentions: number[]) => void;
    members: ProjectMemberLite[];
    placeholder?: string;
}

/** What follows the last @, up to the cursor: a name may hold spaces, but not start with one. */
const NAME_BEING_TYPED = /@((?:[^\s@][^@\n]*)?)$/;

/** After each @, the longest member name written there in full: "Ana López" before "Ana". */
function parseMentions(text: string, members: ProjectMemberLite[]): number[] {
    const longestFirst = [...members].sort((a, b) => b.display_name.length - a.display_name.length);
    const ids = Array.from(text.matchAll(/@/g), ({ index }) => {
        const rest = text.slice(index + 1);
        return longestFirst.find(
            ({ display_name: name }) =>
                rest.startsWith(name) && !/^[\p{L}\p{N}_-]/u.test(rest.slice(name.length))
        )?.user_id;
    });
    return [...new Set(ids.filter((id) => id !== undefined))];
}

export function MentionAutocomplete({ value, onChange, members, placeholder }: Props) {
    const [query, setQuery] = useState<string | null>(null);
    const ref = useRef<HTMLTextAreaElement>(null);

    const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
        const text = e.target.value;
        const cursor = e.target.selectionStart;
        const head = text.slice(0, cursor);
        const m = NAME_BEING_TYPED.exec(head);
        setQuery(m ? (m[1] ?? '') : null);
        onChange(text, parseMentions(text, members));
    };

    const filtered =
        query !== null
            ? members.filter((m) => m.display_name.toLowerCase().includes(query.toLowerCase()))
            : [];

    const insert = (m: ProjectMemberLite) => {
        const node = ref.current;
        if (!node) return;
        const cursor = node.selectionStart;
        const head = value.slice(0, cursor).replace(NAME_BEING_TYPED, () => `@${m.display_name} `);
        const tail = value.slice(cursor);
        const next = head + tail;
        onChange(next, parseMentions(next, members));
        setQuery(null);
        node.focus();
    };

    const open = query !== null && filtered.length > 0;

    return (
        <div className="relative">
            <Textarea
                ref={ref}
                value={value}
                onChange={handleChange}
                placeholder={placeholder}
                rows={3}
                className="rounded-xl"
            />
            {open && (
                <div className="absolute left-0 top-full z-50 mt-1 w-56 rounded-md border bg-white p-1 shadow-md">
                    {filtered.map((m) => (
                        <button
                            key={m.user_id}
                            type="button"
                            onMouseDown={(e) => {
                                // prevent textarea blur before insert
                                e.preventDefault();
                                insert(m);
                            }}
                            className="block w-full text-left px-2 py-1 hover:bg-slate-50 rounded-md text-sm"
                        >
                            @{m.display_name}
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}
