/**
 * Tag lists editor + modal (DJ Sets page) and the shared editor for Settings -> ndlb.
 *
 * One `+` opens this instead of the inline grey add-boxes: pick the list in the dropdown
 * (Artists / Weekly shows / Festivals / Collections), add with the field or remove with ×
 * next to any saved item. The values live in the same localStorage keys the DJ Sets page
 * uses (`ndlb:discover-tags`, `ndlb:collections`), through the callbacks the caller passes.
 */
import { useState } from 'react';

import styles from './discover.module.css';

import { Button } from '/@/shared/components/button/button';
import { Modal } from '/@/shared/components/modal/modal';
import { Select } from '/@/shared/components/select/select';
import { TextInput } from '/@/shared/components/text-input/text-input';

export type TagKind = keyof TagLists;

export interface TagLists {
    artists: string[];
    collections: Array<{ label: string; query: string }>;
    festivals: string[];
    shows: string[];
}

const KINDS: Array<[TagKind, string]> = [
    ['artists', 'Artists'],
    ['shows', 'Weekly shows'],
    ['festivals', 'Festivals'],
    ['collections', 'Collections'],
];

interface TagListsEditorProps {
    lists: TagLists;
    onAdd: (kind: TagKind, label: string) => void;
    onRemove: (kind: TagKind, label: string) => void;
}

export const TagListsEditor = ({ lists, onAdd, onRemove }: TagListsEditorProps) => {
    const [kind, setKind] = useState<TagKind>('artists');
    const [draft, setDraft] = useState('');

    const items: string[] =
        kind === 'collections' ? lists.collections.map((c) => c.label) : lists[kind];

    const add = () => {
        const label = draft.trim();

        if (!label) {
            return;
        }
        onAdd(kind, label);
        setDraft('');
    };

    return (
        <div className={styles.tagEditor}>
            <div className={styles.chipRow}>
                <Select
                    comboboxProps={{ zIndex: 600 }}
                    data={KINDS.map(([value, label]) => ({ label, value }))}
                    onChange={(value) => value && setKind(value as TagKind)}
                    size="xs"
                    value={kind}
                    width={160}
                />
                <TextInput
                    onChange={(e) => setDraft(e.currentTarget.value)}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                            add();
                        }
                    }}
                    placeholder={
                        kind === 'collections'
                            ? 'Add a collection…'
                            : kind === 'artists'
                              ? 'Add artist…'
                              : kind === 'shows'
                                ? 'Add weekly show…'
                                : 'Add festival…'
                    }
                    size="xs"
                    value={draft}
                    width={220}
                />
                <Button disabled={!draft.trim()} onClick={add} size="xs" variant="subtle">
                    +
                </Button>
            </div>
            <div className={styles.chipRow}>
                {items.length === 0 ? (
                    <span className={styles.info}>No saved {kind} yet.</span>
                ) : (
                    items.map((label) => (
                        <span className={styles.tagWrap} key={label}>
                            <span className={styles.chip}>{label}</span>
                            <button
                                className={styles.tagStar}
                                onClick={() => onRemove(kind, label)}
                                title={`Remove ${label}`}
                                type="button"
                            >
                                ×
                            </button>
                        </span>
                    ))
                )}
            </div>
        </div>
    );
};

interface TagManagerModalProps extends TagListsEditorProps {
    onClose: () => void;
}

export const TagManagerModal = ({ lists, onAdd, onClose, onRemove }: TagManagerModalProps) => (
    <Modal
        handlers={{ close: onClose, open: () => {}, toggle: () => {} }}
        opened
        size="md"
        title="Discover tags"
    >
        <div className={styles.tagEditor}>
            <TagListsEditor lists={lists} onAdd={onAdd} onRemove={onRemove} />
        </div>
    </Modal>
);

export default TagListsEditor;
