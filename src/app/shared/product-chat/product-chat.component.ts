import {
  AfterViewChecked,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  HostBinding,
  OnDestroy,
  ViewChild,
  inject,
} from '@angular/core';
import { AsyncPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Params, RouterLink } from '@angular/router';
import { Subject, takeUntil } from 'rxjs';

import { MarkdownTextComponent } from '../../features/analysis-panel/markdown-text.component';
import { FeedbackWidgetComponent } from '../feedback-widget/feedback-widget.component';
import { AppOverlayService } from '../../core/services/app-overlay.service';
import {
  AmbientChapterChoice,
  AmbientChapterService,
  AmbientChapterState,
} from '../../core/services/ambient-chapter.service';
import { BookContextService, CurrentBook } from '../../core/services/book-context.service';
import { BookSummaryService } from '../../core/services/book-summary.service';
import { ProductChatService } from '../../core/services/product-chat.service';
import { HistoryStringKey, historyString } from '../../core/i18n/history-strings';
import {
  ConversationHistoryComponent,
  ConversationResume,
} from './conversation-history.component';
import { hydrateTranscript } from './conversation-hydration';
import {
  AmbientChapterKey,
  ChatLanguage,
  ProductChatResponseDto,
  ProductChatTurnDto,
} from '../../core/models/product-chat';
import { ChatArtifactRef, parseArtifactRefs } from '../../core/models/chat-artifact-ref';
import { chatArtifactDestination } from '../../core/models/chat-artifact-routing';
import { bookSurfaceFocusToken } from '../../core/services/book-surface-focus.service';
import {
  ChatChromeLang,
  ChatStringKey,
  ambientChapterName,
  artifactChipLabel,
  bookLeftMarker,
  bookSwitchMarker,
  chatString,
  faultMessage,
  guideTitle,
} from '../../core/i18n/chat-strings';
// The transcript's entry types. The re-export below has no importer: new code imports them from
// `./product-chat-entries`, as `conversation-hydration.ts` does.
import {
  AssistantEntry,
  BookMarkerEntry,
  ChatEntry,
  FaultEntry,
  UserEntry,
} from './product-chat-entries';

export type {
  AssistantEntry,
  BookMarkerEntry,
  ChatEntry,
  FaultEntry,
  UserEntry,
} from './product-chat-entries';

/**
 * The product assistant, Show: the assistant tab body of the app dock. Answers questions about PageDraft
 * from the shipped guides, and inside a book from that book's artifacts, with a citation on every
 * answer. {@link AppDockComponent} owns the launcher, the drawer, the tab strip (Show's name, from
 * `drawerTitle`, and face) and the close and widen controls, so this renders no header of its own;
 * `roleAssistant` and the empty-state greeting come from the same string map, so names cannot disagree.
 *
 * Stays MOUNTED whether or not its tab shows ({@link AppOverlayService.isTabShowing$} gates only the
 * DOM): the transcript lives in this instance, and unmounting would discard the author's conversation.
 * Chrome is Hebrew-default (`appLang`, as in `ActivityCenterComponent`); each answer's direction comes
 * from the server's `language` field and is never re-detected here.
 *
 * The client SENDS the history window ({@link historyForServer}); {@link conversationId} only threads
 * the server's write. A resume rebuilds the same entry types, so it sends the window an unbroken session
 * would. The book id comes from the route ({@link BookContextService}) and the open chapter from
 * {@link AmbientChapterService}; a chapter tapped on a clarify chip outranks the open one. A book switch
 * keeps the transcript, draws a {@link BookMarkerEntry}, and stops sending the other book's turns.
 *
 * Past the ~700-line ceiling, waived: `entries`, `pending` and the `reset$` unsubscribe are one invariant
 * and stay in one file. No streaming (the citation exists only once the answer completes) and no quota
 * vocabulary (no metering backend exists).
 */
@Component({
  selector: 'app-product-chat',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AsyncPipe,
    FormsModule,
    RouterLink,
    MarkdownTextComponent,
    ConversationHistoryComponent,
    // This component tells the feedback widget NOTHING about chat: it takes its inputs and reaches
    // `FeedbackService` for everything else, so another mount is one line rather than a refactor.
    FeedbackWidgetComponent,
  ],
  templateUrl: './product-chat.component.html',
  styleUrl: './product-chat.component.scss',
})
export class ProductChatComponent implements AfterViewChecked, OnDestroy {
  private readonly chat = inject(ProductChatService);
  private readonly overlays = inject(AppOverlayService);
  private readonly bookContext = inject(BookContextService);
  private readonly ambientChapters = inject(AmbientChapterService);
  private readonly summaries = inject(BookSummaryService);
  private readonly cdr = inject(ChangeDetectorRef);

  private readonly destroy$ = new Subject<void>();

  /**
   * Fires when the transcript is thrown away.
   *
   * This is the WHOLE in-flight safety mechanism, and it is one mechanism on purpose. Every request is
   * piped through `takeUntil(reset$)` as well as `takeUntil(destroy$)`, so a reset UNSUBSCRIBES the
   * request that belonged to the conversation being discarded: RxJS then guarantees that neither
   * `next` nor `error` can still fire, so there is no code path along which a late answer could be
   * appended to the fresh transcript, and the HTTP request itself is cancelled rather than left to land
   * in the background. A second guard at the append site (a conversation serial, say) would read as
   * belt and braces but would be unreachable, and an unreachable rule is one nobody can see applied.
   */
  private readonly reset$ = new Subject<void>();

  /** Scroll container for the transcript, so a new turn is not left below the fold. */
  @ViewChild('scroller') scroller?: ElementRef<HTMLElement>;

  /** The composer's textarea, so a repeated "open Show" can move focus into it. */
  @ViewChild('composerInput') composerInput?: ElementRef<HTMLTextAreaElement>;

  /**
   * A resumed conversation is waiting to be put at its newest turn. One-shot, consumed and lowered by
   * the first {@link ngAfterViewChecked} that finds the container, so no later check re-scrolls.
   *
   * {@link scrollToLatest}'s `setTimeout(0)` cannot serve a resume: `.pc-body` is in the `@else` arm of
   * the history branch, so the pass after `historyOpen = false` first creates it, and with
   * `eventCoalescing: true` (`app.config.ts`) that pass runs AFTER the timer, which then finds no
   * container and does not scroll at all. A flag rather than a longer timer: the moment it needs is
   * that check, whenever it runs.
   */
  private pendingScrollToLatest = false;

  /**
   * App-level chrome language. Hebrew-default per the app-level i18n convention (see the class doc).
   * Hardcoded for now because no global i18n service exists; change here when one is added. Kept
   * private and mirrored on {@link lang} so a spec can flip it the same way the Activity Center's
   * spec does.
   */
  private appLang: ChatChromeLang = 'he';

  /**
   * Whether this tab's content is on screen, owned by the shared service.
   *
   * The dock keeps this component mounted either way, so a false here empties the DOM without
   * touching the transcript below it.
   */
  readonly isTabShowing$ = this.overlays.isTabShowing$('assistant');

  /**
   * The transcript on screen. Its exchanges are also written server-side, best-effort (a `network`
   * fault or a faulted write leaves one unstored), and a resume REBUILDS this array from the stored
   * rows. {@link historyForServer} reads its turns from this array alone (scoped by {@link bookId}),
   * which keeps the resend window one rule rather than two.
   */
  entries: ChatEntry[] = [];

  /**
   * The persisted conversation these turns belong to, or null when nothing is threaded.
   *
   * Null is a normal state, not an error: a fresh drawer until the first answer brings the id the server
   * minted, after the author starts a new conversation, and after the threaded one is deleted. Whatever
   * id the server returns is adopted, even one that differs from the id sent, except an id the author
   * deleted while the answer was in flight; see {@link adoptConversation} and
   * {@link deletedConversationIds}.
   */
  conversationId: string | null = null;

  /**
   * Conversations deleted from the history list during this session, so their ids can never be adopted
   * back onto the thread (see {@link onConversationDeleted} for why this rather than `reset$`).
   *
   * Never cleared, including by {@link startNewConversation}: a deleted server-minted GUID is never
   * handed out again, so refusing it forever refuses nothing, and the set grows by one entry per delete
   * the author confirms by hand.
   */
  private readonly deletedConversationIds = new Set<string>();

  /**
   * The history list is showing INSTEAD of the transcript.
   *
   * Instead of, not beside: the drawer is narrow by default and full-height, so a list rendered
   * alongside a conversation would leave neither readable. The transcript is not destroyed by being
   * covered, and the bar above carries the control that goes back to it.
   */
  historyOpen = false;

  /** The composer's text. Two-way bound. */
  draft = '';

  /** A request is in flight. Blocks a second send and drives the in-flight row. */
  pending = false;

  /**
   * The reset is ARMED: the author asked to start new and the step that does it is one deliberate,
   * differently-labelled click away. See {@link requestReset} for why a second click exists at all.
   */
  confirmingReset = false;

  /**
   * Monotonic across resets. Ids are never reused, so a cleared transcript can never collide with the
   * `track` identity of a turn the view is still tearing down.
   */
  private nextId = 1;

  /**
   * The book the drawer is currently looking at, or null outside one. Mirrored from
   * {@link BookContextService} so the OnPush template reads a plain field.
   */
  book: CurrentBook | null = null;

  /**
   * The chapter surface's latest snapshot, or null when no book surface is publishing one. Written by
   * the `ambient$` subscription and read by nothing: {@link ambient} asks {@link AmbientChapterService}
   * directly, scoped to the book the drawer names, because during a book switch this can hold the
   * PREVIOUS book's chapter. That subscription's job is its `markForCheck()`, which re-renders the
   * context line when the editor publishes: removing this field must not remove it.
   */
  private ambientState: AmbientChapterState | null = null;

  /**
   * Whether the current book has book briefs built, or null while unknown.
   *
   * NULL IS NOT "NO". The tutoring empty state is shown only on a definite false, so a book whose
   * status read has not landed (or failed) gets the ordinary greeting rather than being told its briefs
   * are missing on no evidence.
   */
  briefsBuilt: boolean | null = null;

  /**
   * The language {@link briefsBuilt} was read against, or null when it was read before the book's own
   * language was known. Briefs are stored PER LANGUAGE, and `BookContextService` publishes the id first
   * with a null language and re-emits when the read lands, so without this the first read (always keyed
   * 'he') would stand for the life of the book and an English book could be judged against a slot it has
   * no rows in.
   */
  private briefsLanguage: string | null = null;

  constructor() {
    // Disarm on leaving the tab. Without this the confirmation could sit armed behind a closed drawer
    // and be completed days later by a click the author no longer connects to the question, which is
    // precisely the accident the confirmation exists to prevent.
    this.isTabShowing$.pipe(takeUntil(this.destroy$)).subscribe(showing => {
      if (showing) return;
      // Also RETURN TO THE CONVERSATION on the way out. The history list is a detour, not a
      // place: reopening the drawer onto a list the author left open minutes ago would hide the
      // conversation they came back for, and the list is one press away either way.
      const armed = this.confirmingReset || this.historyOpen;
      this.confirmingReset = false;
      this.historyOpen = false;
      if (armed) this.cdr.markForCheck();
    });

    // "Open Show" while the assistant tab already shows changes no state, so `activeTab$` and
    // `isTabShowing$` do not emit. `tabOpenRequested$` fires on every call, so this covers that case
    // and a fresh open alike (see {@link focusComposer}).
    this.overlays.tabOpenRequested$.pipe(takeUntil(this.destroy$)).subscribe(tab => {
      if (tab === 'assistant') this.focusComposer();
    });

    this.bookContext.currentBook$
      .pipe(takeUntil(this.destroy$))
      .subscribe(book => this.onBookContextChanged(book));

    // The open chapter, pushed by the editor page. Its own subscription rather than a combineLatest
    // with the book above, because the two are genuinely independent facts arriving on their own ticks
    // and the reconciliation between them is a READ-time check (see {@link ambient}), not a join.
    this.ambientChapters.ambient$.pipe(takeUntil(this.destroy$)).subscribe(state => {
      this.ambientState = state;
      this.cdr.markForCheck();
    });
  }

  /**
   * The book changed, or its title landed.
   *
   * The MARKER is keyed on the id, not on the emission: the service emits a second time when the title
   * arrives, and writing a marker for that would put two rules in the transcript for one switch. A
   * marker is also not written for the FIRST book of an empty transcript - there is nothing above it to
   * separate from, and a conversation that opens with "from here on I am looking at X" before a word
   * has been said reads as noise rather than as a boundary.
   */
  private onBookContextChanged(book: CurrentBook | null): void {
    const previousId = this.book?.bookId ?? null;
    const nextId = book?.bookId ?? null;
    this.book = book;

    if (previousId !== nextId) {
      this.briefsBuilt = null;
      if (this.entries.length > 0) {
        this.entries = [
          ...this.entries,
          { kind: 'book-marker', id: this.nextId++, bookId: nextId, title: book?.title ?? null },
        ];
        this.scrollToLatest();
      }
      this.loadBriefsState(book);
    } else if (book && this.briefsLanguage !== (book.language?.trim() || null)) {
      // SAME book, and its language has now landed. `BookContextService` publishes the id first with a
      // null language, so the first read was keyed 'he'; briefs are stored per language, so an English
      // book must re-read or be judged against a slot it has no rows in. The id is unchanged, so nothing
      // else re-fetches.
      this.loadBriefsState(book);
    }

    if (book) {
      // Same book, title landed: update the LAST marker for this book in place, so a marker written
      // before the title arrived does not keep saying "this book" forever.
      for (let i = this.entries.length - 1; i >= 0; i--) {
        const entry = this.entries[i];
        if (entry.kind !== 'book-marker') continue;
        if (entry.bookId === book.bookId && entry.title === null && book.title) {
          this.entries = [
            ...this.entries.slice(0, i),
            { ...entry, title: book.title },
            ...this.entries.slice(i + 1),
          ];
        }
        break;
      }
    }

    this.cdr.markForCheck();
  }

  /**
   * Read whether this book has briefs, for the tutoring empty state.
   *
   * The BRIEFS STATUS and not a general book read, because that is the one fact the empty state turns
   * on. A failure leaves {@link briefsBuilt} null, which renders the ordinary greeting: telling an
   * author their briefs are missing because a status GET failed would be the surface fabricating a
   * state, which is the same class of error the whole feature exists to avoid, just in chrome.
   */
  private loadBriefsState(book: CurrentBook | null): void {
    if (!book) return;
    const bookId = book.bookId;
    // The language this read was keyed on, so a later emission that CHANGES it re-reads. Recorded even
    // when it is null, because null is what says "we asked before the book's language was known".
    this.briefsLanguage = book.language?.trim() || null;

    this.summaries
      .getBookSummaryStatus(bookId, this.briefsLanguage || 'he')
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: status => {
          if (this.book?.bookId !== bookId) return;
          // "Built" means there is something to answer FROM, which is per-chapter brief coverage. A
          // book mid-build (some chapters done) is not in the never-built state the empty state
          // describes, so it is not offered the build affordance.
          this.briefsBuilt = !!status && (status.hasSummary || status.builtChapters > 0);
          this.cdr.markForCheck();
        },
        error: () => {
          if (this.book?.bookId !== bookId) return;
          this.briefsBuilt = null;
          this.cdr.markForCheck();
        },
      });
  }

  /** Dir on the host, so this surface mirrors with the app language even mounted on its own. */
  @HostBinding('attr.dir')
  get dir(): 'rtl' | 'ltr' {
    return this.appLang === 'he' ? 'rtl' : 'ltr';
  }

  /** The chrome language, for the template and for specs. */
  get lang(): ChatChromeLang {
    return this.appLang;
  }

  /** Snapshot of whether this tab is showing, for the imperative paths and for specs. */
  get isShowing(): boolean {
    return this.overlays.isTabShowing('assistant');
  }

  /** Resolve a localized chrome string. */
  label(key: ChatStringKey): string {
    return chatString(this.appLang, key);
  }

  /**
   * Resolve a localized HISTORY string. A second resolver rather than more keys in `chat-strings.ts`:
   * strings travel with the control they name, and these belong to {@link ConversationHistoryComponent}.
   */
  historyLabel(key: HistoryStringKey): string {
    return historyString(this.appLang, key);
  }

  /** The display title of a cited guide, falling back to the raw id for a guide we do not know. */
  citationTitle(id: string): string {
    return guideTitle(this.appLang, id);
  }

  /** The id to send with the next question, or null outside a book. */
  get bookId(): string | null {
    return this.book?.bookId ?? null;
  }

  /**
   * The book's name for the context line, falling back to "this book".
   *
   * The FALLBACK RATHER THAN HIDING THE LINE: a book IS open, that is the fact the line states, and a
   * line that appeared a moment after the drawer opened would read as a flicker instead of as a state.
   */
  get bookTitleLabel(): string {
    return this.book?.title?.trim() || this.label('bookContextUnnamed');
  }

  /**
   * The chapter snapshot, ONLY when it belongs to the book this drawer currently names.
   *
   * The book-id agreement is the whole guard. `BookContextService` derives from the router and
   * `AmbientChapterService` is pushed by the editor's change detection, so on a book switch there is a
   * window in which they disagree. Sending the pair from that window would put book A's chapter on a
   * request about book B, which is the same wrong-chapter fabrication as answering about chapter 3 when
   * the author named chapter 5, with the books swapped instead of the chapters.
   */
  private get ambient(): AmbientChapterState | null {
    return this.ambientChapters.forBook(this.book?.bookId ?? null);
  }

  /**
   * The chapter Show is looking at, or null when none is.
   *
   * Null covers three different real states and deliberately does not distinguish between them here,
   * because the SURFACE treats them identically (no chapter half on the context line): a book with no
   * chapters, the book-review dashboard (where the editor publishes null by contract), and a
   * book-scoped page that is not the editor at all (import, export), where nothing is publishing.
   * The WIRE keeps the distinction that matters, sending an explicit null rather than omitting the key.
   */
  get ambientChapter(): AmbientChapterChoice | null {
    return this.ambient?.openChapter ?? null;
  }

  /** The open chapter's display name for the context line, or null when there is no chapter. */
  get ambientChapterLabel(): string | null {
    const chapter = this.ambientChapter;
    return chapter ? ambientChapterName(this.appLang, chapter) : null;
  }

  /**
   * The context line's accessible name. With a chapter it names both values, because the line separates
   * them by nothing but a dot and a screen reader would otherwise run the book and chapter titles
   * together. With no chapter it is the plain `bookContextAria` label.
   */
  get bookContextAriaLabel(): string {
    const base = this.label('bookContextAria');
    const chapter = this.ambientChapterLabel;
    if (!chapter) return base;
    return `${base}: ${this.bookTitleLabel}. ${this.label('bookContextChapterAria')}: ${chapter}`;
  }

  /** How a clarify chip and an "about" tag name a chapter. One function, so they cannot disagree. */
  chapterChoiceLabel(chapter: AmbientChapterChoice): string {
    return ambientChapterName(this.appLang, chapter);
  }

  /** The "this turn was about X" tag on a turn re-asked from a clarify chip. */
  askedAboutLabel(chapter: string): string {
    return this.label('askedAboutChapter').replace('{0}', chapter);
  }

  /** The sentence a context-change marker shows. */
  markerText(entry: BookMarkerEntry): string {
    return entry.bookId
      ? bookSwitchMarker(this.appLang, entry.title)
      : bookLeftMarker(this.appLang);
  }

  /** A book-artifact chip's visible name. Falls back to the raw ref for a type we do not know. */
  artifactLabel(ref: ChatArtifactRef): string {
    return artifactChipLabel(this.appLang, ref);
  }

  /**
   * Where a chip goes, or null when it must render UNLINKED.
   *
   * Routed against the ANSWER's book, not the current one - see {@link AssistantEntry.bookId}.
   */
  artifactLink(ref: ChatArtifactRef, bookId: string | null): unknown[] | null {
    return chatArtifactDestination(ref, bookId)?.link ?? null;
  }

  /** The query params that go with {@link artifactLink}. Empty object when there is no destination. */
  artifactQueryParams(ref: ChatArtifactRef, bookId: string | null): Params {
    return chatArtifactDestination(ref, bookId)?.queryParams ?? {};
  }

  /** The "this answer is thinner than usual" sentence, for a partial book fault on a good answer. */
  get bookThinNote(): string {
    return this.label('bookThinNote');
  }

  /**
   * Whether the empty state should be the BOOK one: inside a book, definitely nothing built.
   *
   * Requires a definite `false` on {@link briefsBuilt}. Unknown renders the app-level greeting, which
   * is the honest thing to show when the surface does not know what it would be claiming.
   */
  get showBookEmptyState(): boolean {
    return !!this.book && this.briefsBuilt === false;
  }

  /**
   * The build affordance's destination: the book briefs status row, NOT a build button here. The row
   * owns the consent prompt, the estimates, the live progress and the job-registry tracking; a second
   * trigger in the drawer would bypass all of that or duplicate it, and a duplicated consent flow drifts
   * from the real one.
   */
  get buildBriefsLink(): unknown[] | null {
    return this.bookId ? ['/books', this.bookId] : null;
  }

  get buildBriefsQueryParams(): Params {
    return { focus: bookSurfaceFocusToken({ target: 'status', stage: 'summary' }) };
  }

  /** The singular or plural citation label, so one guide does not get introduced as several. */
  citationLabel(ids: string[]): string {
    return this.label(ids.length === 1 ? 'citationOne' : 'citationMany');
  }

  /**
   * A citation chip was clicked. The chip's own `routerLink` navigates; this CLOSES the dock.
   *
   * The drawer is a full-height panel with no modal semantics, so left open it would sit over the page
   * it just sent the author to (nearly all of it at a narrow viewport). This component stays mounted, so
   * the transcript and the composer's contents survive; the scroll container is rebuilt on reopen, so
   * the scroll position does not.
   * `close()` rather than `closeTab('assistant')`, because the whole dock has to get out of the way.
   */
  openCitation(): void {
    this.overlays.close();
  }

  /** The honest sentence for a fault code. Distinct per reason; never a generic catch-all. */
  faultText(reason: string): string {
    return faultMessage(this.appLang, reason);
  }

  /** Per-message direction, from the SERVER's answer language. Never re-detected here. */
  dirFor(language: ChatLanguage): 'rtl' | 'ltr' {
    return language === 'he' ? 'rtl' : 'ltr';
  }

  // Angular's template type checker does not narrow a discriminated union from an `@if` condition, so
  // each branch asks for its own already-narrowed value via `@if (asX(entry); as x)`. Returning null
  // rather than a boolean is what makes the narrowing survive into the block.

  asUser(entry: ChatEntry): UserEntry | null {
    return entry.kind === 'user' ? entry : null;
  }

  asAssistant(entry: ChatEntry): AssistantEntry | null {
    return entry.kind === 'assistant' ? entry : null;
  }

  asFault(entry: ChatEntry): FaultEntry | null {
    return entry.kind === 'fault' ? entry : null;
  }

  asMarker(entry: ChatEntry): BookMarkerEntry | null {
    return entry.kind === 'book-marker' ? entry : null;
  }

  // The dock owns the launcher, the close button, the widen control and Escape. All this surface can
  // do is bring its own tab forward, which is what a deep link or a keyboard shortcut into the
  // assistant would use.

  /** Bring the assistant tab forward, opening the dock if it is closed. */
  show(): void {
    this.overlays.openTab('assistant');
  }

  /** Dismiss this tab. A no-op if the author has already switched to the other one. */
  close(): void {
    this.overlays.closeTab('assistant');
  }

  /**
   * Whether there is anything a reset would throw away. The control is not rendered when this is false,
   * so the empty state has no button to mis-click.
   */
  get hasConversation(): boolean {
    // A request in flight always has its own user turn in the transcript already, so this covers the
    // in-flight case without a second clause that nothing could reach.
    return this.entries.length > 0;
  }

  /**
   * ARM "start new"; the first click changes nothing. The second step exists because starting new
   * EMPTIES THE WINDOW: the next question is answered with no memory of what came before, and an author
   * who did not mean that gets a confusingly amnesiac answer. Nothing is lost (the old conversation
   * stays listed), so the confirmation asks about a change of thread, not a destruction.
   *
   * Refused while a request is in flight, so the armed state cannot be waiting when the answer lands.
   */
  requestReset(): void {
    if (this.pending || !this.hasConversation) return;
    this.confirmingReset = true;
  }

  /** Stand down, leaving the transcript untouched. */
  cancelReset(): void {
    this.confirmingReset = false;
  }

  /** The second, deliberate click. Only this one clears anything. */
  confirmReset(): void {
    if (!this.confirmingReset || this.pending) return;
    this.startNewConversation();
  }

  /**
   * Start a new conversation: empty the transcript on screen and stop threading the old one. This is
   * the ONE way to start fresh. Dropping {@link conversationId} makes the next question mint a new
   * conversation server-side, so the old one stays listed and nothing is destroyed.
   *
   * Public and safe on its own terms, though the UI reaches it only through the two-step confirmation:
   * `reset$` cancels anything in flight before the transcript is replaced, so the previous
   * conversation's answer cannot be appended and its id cannot be adopted. See {@link reset$}.
   *
   * The composer's text is left alone: it is what the author is about to say.
   */
  startNewConversation(): void {
    this.reset$.next();
    this.entries = [];
    this.conversationId = null;
    this.pending = false;
    this.confirmingReset = false;
    this.historyOpen = false;
    this.cdr.markForCheck();
  }

  /** Show the history list, or go back to the conversation. One control, two labels. */
  toggleHistory(): void {
    this.historyOpen = !this.historyOpen;
    // Opening history is an answer to "did you mean to start a new conversation?" as clearly as Cancel
    // is: the author is going somewhere else.
    this.confirmingReset = false;
    this.cdr.markForCheck();
  }

  /** The label on that control: it names where the press GOES, not the state it leaves. */
  get historyToggleLabel(): string {
    return this.historyLabel(this.historyOpen ? 'historyBack' : 'historyTrigger');
  }

  /**
   * Open a conversation picked from history; the panel has already loaded its whole transcript.
   *
   * The rows are rebuilt into the entry types a live session holds (ask-time book per entry, failed
   * exchanges as faults, markers re-derived), because {@link historyForServer} runs over the result and
   * its output is what the byte-identity pin is about. Nothing here composes, caps or selects. `reset$`
   * fires first, as in {@link startNewConversation}, so a request from the conversation being left can
   * neither append its answer here nor have its id adopted.
   */
  resumeConversation(resumed: ConversationResume): void {
    if (!resumed?.id) return;
    this.reset$.next();
    this.pending = false;
    this.confirmingReset = false;

    const hydrated = hydrateTranscript(resumed.messages ?? [], {
      firstId: this.nextId,
      currentBookId: this.bookId,
      currentBookTitle: this.book?.title ?? null,
      fallbackLanguage: this.appLang,
    });

    this.entries = hydrated.entries;
    // Continue the session's own counter rather than restarting it: ids are never reused, so a turn the
    // view is still tearing down can never collide with a hydrated one.
    this.nextId = hydrated.nextId;
    this.conversationId = resumed.id;
    this.historyOpen = false;
    // ASK FOR THE SCROLL, do not attempt it: the container this needs does not exist yet, and will not
    // exist until the check the line above triggers. See {@link pendingScrollToLatest}.
    this.pendingScrollToLatest = true;
    this.cdr.markForCheck();
  }

  /**
   * A conversation was deleted from the list. When it was the current thread, the transcript stays on
   * screen and only the threading stops, so the next question starts a new conversation.
   *
   * Does NOT fire `reset$`, which would throw away an answer the author is waiting for. A request sent
   * before the delete still carries the deleted id, and {@link adoptConversation} would write it back
   * onto the thread (and the server would mint a stray one-exchange conversation), so the id goes into
   * {@link deletedConversationIds} for it to refuse. Recorded whether or not it is the thread on screen:
   * refusing an id no request returns costs nothing.
   */
  onConversationDeleted(id: string): void {
    if (!id) return;
    this.deletedConversationIds.add(id);
    if (this.conversationId !== id) return;
    this.conversationId = null;
    this.cdr.markForCheck();
  }

  /** Whether the composer's current contents can be sent. */
  get canSend(): boolean {
    return !this.pending && this.draft.trim().length > 0;
  }

  /** Send whatever is in the composer. */
  submit(): void {
    if (!this.canSend) return;
    const question = this.draft.trim();
    this.draft = '';
    this.ask(question);
  }

  /** Fill the composer from an empty-state example, so the author can edit before sending. */
  useExample(key: ChatStringKey): void {
    this.draft = this.label(key);
  }

  /**
   * Retry a failed exchange: cut the fault and the user turn it answered, then re-ask through
   * {@link ask}, so a retry travels the same code as a fresh question and the turn is not duplicated.
   *
   * The turn above is cut ONLY if it is this fault's own question. Live it always is (`ask()` writes the
   * same string into both, and `fileForRequest` files a late fault directly above a newer marker), but
   * hydration emits a retried failure's fault alone (see `conversation-hydration.ts`), so the entry
   * above it can belong to a different exchange, and cutting it would delete an unrelated question.
   */
  retry(entry: FaultEntry): void {
    if (this.pending) return;
    // A fault outlives a book switch, so retrying one raised in another book would re-ask it against
    // whatever is open now, quietly turning a question about one manuscript into a question about
    // another. Same rule, and the same reason, as the clarify chips.
    if (entry.bookId !== this.bookId) return;
    const at = this.entries.indexOf(entry);
    if (at < 0) return;
    const above = at > 0 ? this.entries[at - 1] : null;
    const from = above?.kind === 'user' && above.text === entry.question ? at - 1 : at;
    // CUT THE PAIR OUT, do not truncate the tail. A fault is no longer necessarily the last entry:
    // `fileForRequest` files a late one ABOVE any marker written while it was in flight, so a
    // `slice(0, from)` would take the marker and every turn after it with it.
    this.entries = [...this.entries.slice(0, from), ...this.entries.slice(at + 1)];
    this.ask(entry.question);
  }

  /** Whether a failed exchange still belongs to the book on screen, and may be retried. */
  canRetry(entry: FaultEntry): boolean {
    return !this.pending && entry.bookId === this.bookId;
  }

  /**
   * The author answered a clarifying question by tapping a chapter.
   *
   * Re-asks the SAME sentence, untouched, with the chosen chapter as the ambient key. Appending
   * "(chapter 3)" instead would go through the server's explicit-number path, where a 1-based label
   * against the 0-based order is ambiguous and can resolve to two chapters; the id resolves exactly one.
   *
   * Refused once the book has moved on: the chips outlive their book and `ask` sends the book open now,
   * so a stale chip would put book A's chapter id on a request about book B, where the server falls back
   * to the ORDER and grounds the answer in the wrong chapter. The template hides the chips too; both
   * sides enforce it so one wire change cannot undo it.
   */
  chooseChapter(
    clarify: { question: string; bookId: string | null },
    chapter: AmbientChapterChoice
  ): void {
    if (this.pending) return;
    if (clarify.bookId !== this.bookId) return;
    this.ask(clarify.question, chapter);
  }

  /** Whether a clarify block still belongs to the book on screen, and may be offered. */
  clarifyIsCurrent(clarify: { bookId: string | null }): boolean {
    return clarify.bookId === this.bookId;
  }

  /**
   * @param chapterOverride A chapter the author picked EXPLICITLY from a clarify chip. It outranks the
   * ambient one, which is the client's half of "explicit beats ambient": the author has just answered
   * the question of which chapter they meant, so whatever happens to be open must not overrule them.
   */
  private ask(question: string, chapterOverride?: AmbientChapterChoice | null): void {
    // Sending is an answer to "did you mean to start over?" as clearly as Cancel is.
    this.confirmingReset = false;
    const history = this.historyForServer();
    // CAPTURED, not re-read on arrival. The author can navigate to another book while the answer is in
    // flight, and this answer is about the book it was ASKED in; re-reading the current book on arrival
    // would file it under the wrong manuscript and route its chips there too.
    const bookId = this.bookId;
    // Captured for the same reason and read ONCE, so the chapter this question is answered about is the
    // chapter that was on screen when it was asked. Reading it again on arrival would let an author who
    // switched chapters mid-answer get a reply filed under a chapter they had already left.
    const chapter = chapterOverride ?? this.ambientChapter;
    // The transcript position this question was asked AT. Ids are monotonic across the session, so any
    // context-change marker written while the answer is in flight carries a HIGHER id, and that is what
    // lets the answer be filed above it (see {@link fileForRequest}).
    const askedAt = this.nextId;
    this.entries = [
      ...this.entries,
      {
        kind: 'user',
        id: this.nextId++,
        text: question,
        bookId,
        askedAboutChapter: chapterOverride ? this.chapterChoiceLabel(chapterOverride) : null,
      },
    ];
    this.pending = true;
    this.scrollToLatest();

    const ambient: AmbientChapterKey | null = chapter
      ? { id: chapter.id, order: chapter.order }
      : null;

    this.chat
      // The conversation id rides along as a THREADING KEY: it says where the server writes this
      // exchange, and nothing about what the server reads. Null on the first question of a fresh
      // conversation, which is how the server knows to mint one and hand the id back.
      .ask(question, history, this.appLang, bookId, ambient, this.conversationId)
      // `reset$` as well as `destroy$`: a reset ends this request outright, so its answer cannot be
      // appended to the transcript that replaced the one it was asked in.
      .pipe(takeUntil(this.destroy$), takeUntil(this.reset$))
      .subscribe({
        next: res => this.acceptResponse(res, question, bookId, askedAt),
        error: () => this.acceptFault('network', question, askedAt, bookId),
      });
  }

  /**
   * Put an arriving entry where its question was ASKED, not at the end of the transcript.
   *
   * A request in flight across a book switch lands after the switch's marker, and appending it would
   * file an answer about book A under a rule that says "from here on, book B". It is inserted ABOVE any
   * marker written since the question was asked. Ids are monotonic and never reused (see
   * {@link nextId}), so "written since" is an id comparison, not an index other insertions could shift.
   */
  private fileForRequest(entry: ChatEntry, askedAt: number): void {
    const at = this.entries.findIndex(e => e.kind === 'book-marker' && e.id > askedAt);
    this.entries = at < 0
      ? [...this.entries, entry]
      : [...this.entries.slice(0, at), entry, ...this.entries.slice(at)];
  }

  /**
   * Turn a 200 into a transcript entry.
   *
   * The `isGrounded` branch is the entire point of the contract, so it is the FIRST thing tested and
   * the two outcomes produce different entry kinds rather than the same bubble with a flag on it. A
   * fail-safe carries prose in `answer` too, and that prose is deliberately not rendered: the server
   * has only two fail-safe sentences for four fault codes, so the client's per-reason copy says more,
   * and putting server prose in the failure block would make it read like a short answer.
   */
  private acceptResponse(
    res: ProductChatResponseDto,
    question: string,
    bookId: string | null,
    askedAt: number
  ): void {
    // ADOPTED BEFORE THE isGrounded BRANCH, deliberately: a fail-safe exchange is persisted too (a
    // thumbs-down on a failure is signal, not noise), so its answer carries a conversation id just as a
    // good one does. Threading only on success would start a fresh conversation for every question
    // asked after a refusal.
    this.adoptConversation(res);
    if (!res?.isGrounded) {
      // The fail-safe carries a stored id too (a failed exchange is persisted flagged), and the feedback
      // widget mounts on it: a thumbs-down on a refusal is signal.
      this.acceptFault(
        res?.faultReason ?? 'unknown',
        question,
        askedAt,
        bookId,
        res?.assistantMessageId ?? null
      );
      return;
    }
    this.fileForRequest(
      {
        kind: 'assistant',
        id: this.nextId++,
        text: res.answer ?? '',
        guideIds: res.guideIds ?? [],
        language: res.language === 'en' ? 'en' : 'he',
        bookId,
        // The PERSISTED id this answer was written to, or null when the write faulted. The feedback
        // widget anchors to it, and a null renders no widget rather than a vote that cannot be stored.
        messageId: res.assistantMessageId ?? null,
        // Parsed here rather than at render time so the template does not re-parse on every change
        // detection pass, and so an unknown ref is resolved once into the "renders unlinked" shape.
        artifactRefs: parseArtifactRefs(res.artifactRefs),
        // A fault on a GROUNDED answer is the partial case: the answer stands and one source was
        // unreadable. Carried onto the entry so the note travels with the answer it qualifies.
        bookFaultReason: res.bookFaultReason ?? null,
        clarify: this.clarifyFor(res, question, bookId),
      },
      askedAt
    );
    this.settle();
  }

  /**
   * The clarify chips this answer should carry, or null. Three guards:
   *
   *  1. The server asked. Its flag is computed from the selection, never from the prose, so it is false
   *     whenever a chapter resolved: Show never asks while the chapter is open on screen.
   *  2. The chapter list belongs to THIS answer's book, the id captured when the question was sent.
   *  3. There is more than one chapter. The server enforces this too; it is repeated here so one wire
   *     change cannot put a clarifying question on a single-chapter book.
   */
  private clarifyFor(
    res: ProductChatResponseDto,
    question: string,
    bookId: string | null
  ): { question: string; choices: readonly AmbientChapterChoice[]; bookId: string | null } | null {
    if (res.needsChapterClarification !== true) return null;
    const chapters = this.ambientChapters.forBook(bookId)?.chapters ?? [];
    if (chapters.length < 2) return null;
    // The book is carried so the chips can be withdrawn once it changes: they outlive the book they were
    // offered for, and a chapter of the previous book must never ride a request about this one.
    return { question, choices: chapters, bookId };
  }

  /**
   * Take the conversation id the server used for this exchange.
   *
   * A returned id wins even when it differs from the one sent: a stale id starts a new conversation
   * server-side, so keeping the dead id would write each later turn into yet another one-exchange row.
   * A null is left alone: the persistence write faulted while the answer stood, and dropping the id
   * would detach the next question from a conversation that exists. The one exception is an id the
   * author deleted while this answer was in flight; see {@link onConversationDeleted}.
   */
  private adoptConversation(res: ProductChatResponseDto | null | undefined): void {
    const id = res?.conversationId;
    if (!id || id === this.conversationId) return;
    if (this.deletedConversationIds.has(id)) return;
    this.conversationId = id;
  }

  /**
   * @param messageId The persisted assistant row this refusal was written to, or null. Null on the
   * `network` path, where no response came back and so no row was written, and on a server fail-safe
   * whose assistant write faulted. A fail-safe that was stored is persisted flagged and takes feedback.
   */
  private acceptFault(
    reason: string,
    question: string,
    askedAt: number,
    bookId: string | null,
    messageId: string | null = null
  ): void {
    this.fileForRequest(
      { kind: 'fault', id: this.nextId++, reason, question, bookId, messageId },
      askedAt
    );
    this.settle();
  }

  private settle(): void {
    this.pending = false;
    this.cdr.markForCheck();
    this.scrollToLatest();
  }

  /**
   * The transcript as the server should see it: real turns only.
   *
   * Faults are excluded: a fail-safe is the assistant declining to speak, and replaying it as an
   * `assistant` turn would condition the next answer on words it never said. The service then caps how
   * many turns go on the wire, and the server applies the window it actually reads.
   *
   * A resumed conversation reaches this as ordinary `entries` (see `conversation-hydration.ts`), so it
   * produces the window an unbroken session would have sent, which the byte-identity pin asserts. Any
   * change here changes the prompt for hydrated and live sessions at once.
   */
  private historyForServer(): ProductChatTurnDto[] {
    const current = this.bookId;
    const turns: ProductChatTurnDto[] = [];
    for (const e of this.entries) {
      // A turn taken in a DIFFERENT book stays on screen under its marker but does not go up. A turn
      // taken outside any book (`bookId: null`) is product Q&A and always goes up. A product question
      // asked inside book A is tagged A and dropped after a switch: the conservative direction, since
      // telling it from a book question would re-derive the server's classification here.
      if (e.kind === 'user' || e.kind === 'assistant') {
        if (e.bookId !== null && e.bookId !== current) continue;
      }
      if (e.kind === 'user') turns.push({ role: 'user', content: e.text });
      else if (e.kind === 'assistant') turns.push({ role: 'assistant', content: e.text });
      // A `book-marker` is never sent: nobody said it. It is a rule drawn in the transcript, and the
      // scoping above is what makes it true on the wire rather than only on screen.
    }
    return turns;
  }

  /**
   * Keep the newest turn in view. Deferred by a `setTimeout(0)`, not a frame: under `eventCoalescing`
   * the render pass can run after the timer (see {@link pendingScrollToLatest}), so the new node is not
   * guaranteed to exist when this measures.
   *
   * The live-append path only. A resume cannot use this; see {@link pendingScrollToLatest} for why and
   * for the cycle it waits for instead.
   */
  private scrollToLatest(): void {
    setTimeout(() => {
      const el = this.scroller?.nativeElement;
      if (el) el.scrollTop = el.scrollHeight;
    });
  }

  /**
   * Serves a resume's {@link pendingScrollToLatest} on the first check that finds the container; every
   * other check costs one boolean read.
   */
  ngAfterViewChecked(): void {
    if (!this.pendingScrollToLatest) return;
    const el = this.scroller?.nativeElement;
    // Still no container: leave the request standing so the check that finally renders it can serve it.
    if (!el) return;
    // LOWERED BEFORE THE WRITE, so every later check is a single boolean read that does nothing. An
    // author who scrolls up to re-read a resumed conversation must not be dragged back down by the next
    // unrelated change-detection pass.
    this.pendingScrollToLatest = false;
    el.scrollTop = el.scrollHeight;
  }

  /**
   * Move focus into the composer after a `setTimeout(0)`: the composer is not in the DOM while the tab is
   * closed (`@if (isTabShowing$ | async)`), so a freshly opened dock needs a render before
   * `nativeElement` resolves, and under `eventCoalescing` the timer can fire before that render.
   */
  private focusComposer(): void {
    setTimeout(() => this.composerInput?.nativeElement?.focus());
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
    this.reset$.complete();
    // Scoped to THIS tab: tearing this body down while the author is reading the activity tab must
    // not close the drawer they are looking at.
    this.overlays.closeTab('assistant');
  }
}
