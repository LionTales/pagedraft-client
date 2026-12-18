import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { SceneService } from './scene.service';

// The query name must equal the split action's `[FromQuery] bool acceptNotesLoss` in the API's
// `ScenesController`; the component spec replaces this service with a spy, so only this spec reads the URL.
const SPLIT_URL = '/api/books/b1/chapters/c1/scenes/split-scenes';

describe('SceneService', () => {
  let svc: SceneService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    svc = TestBed.inject(SceneService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  describe('splitScenes', () => {
    it('POSTs the split route with an empty body and no query when the notes loss is not accepted', () => {
      svc.splitScenes('b1', 'c1').subscribe();

      const req = http.expectOne(SPLIT_URL);
      expect(req.request.method).toBe('POST');
      expect(req.request.urlWithParams).toBe(SPLIT_URL);
      expect(req.request.body).toEqual({});
      req.flush([]);
    });

    it('POSTs the same route with acceptNotesLoss=true when the loss is accepted', () => {
      svc.splitScenes('b1', 'c1', true).subscribe();

      const req = http.expectOne(`${SPLIT_URL}?acceptNotesLoss=true`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({});
      req.flush([]);
    });
  });
});
