import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  COLLECTION_SECTION_COPY,
  deriveCollectionViewState,
  filterPublishedCollectionProducts,
} from '../src/utils/collectionSection.js';
import { PLACEHOLDER_TESTIMONIALS } from '../src/data/testimonials.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const readSrc = (rel) => fs.readFileSync(path.resolve(__dirname, '../src', rel), 'utf8');

describe('Phase 4F Storefront & Brand Identity Cleanup', () => {
  it('filters published collection products without fabricating mock data or exposing drafts', () => {
    assert.deepEqual(filterPublishedCollectionProducts(null), []);
    assert.deepEqual(filterPublishedCollectionProducts([]), []);

    const mixed = [
      { id: 'draft-1', status: 'DRAFT', name: 'Secret Draft' },
      { id: 'active-1', status: 'ACTIVE', name: 'Ceramic Mug' },
      { id: 'oos-1', status: 'OUT_OF_STOCK', name: 'Jute Tote' },
      null,
    ];
    const filtered = filterPublishedCollectionProducts(mixed);
    assert.deepEqual(
      filtered.map((p) => p.id),
      ['active-1', 'oos-1']
    );
  });

  it('derives accurate collection loading, empty, error, static, and carousel states', () => {
    assert.equal(COLLECTION_SECTION_COPY.heading, 'Explore Our Collection');
    assert.equal(
      COLLECTION_SECTION_COPY.subheading,
      'Handcrafted treasures for every corner of your home.'
    );

    const emptyView = deriveCollectionViewState({ status: 'empty', products: [] });
    assert.equal(emptyView.shouldRenderSection, false);

    const readyZeroView = deriveCollectionViewState({ status: 'ready', products: [] });
    assert.equal(readyZeroView.shouldRenderSection, false);

    const loadingView = deriveCollectionViewState({ status: 'loading', products: [] });
    assert.equal(loadingView.shouldRenderSection, true);
    assert.equal(loadingView.showSkeletons, true);
    assert.equal(loadingView.showCarouselControls, false);

    const errorView = deriveCollectionViewState({ status: 'error', products: [] });
    assert.equal(errorView.shouldRenderSection, true);
    assert.equal(errorView.showError, true);
    assert.equal(errorView.showProducts, false);

    const oneProductView = deriveCollectionViewState({
      status: 'ready',
      products: [{ id: 'p1', status: 'ACTIVE' }],
      hasCarouselOverflow: false,
    });
    assert.equal(oneProductView.showProducts, true);
    assert.equal(oneProductView.showCarouselControls, false);
    assert.equal(oneProductView.centerStaticGrid, true);

    const threeDesktopView = deriveCollectionViewState({
      status: 'ready',
      products: [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }],
      hasCarouselOverflow: false,
    });
    assert.equal(threeDesktopView.showCarouselControls, false);
    assert.equal(threeDesktopView.centerStaticGrid, true);

    const threeMobileOverflowView = deriveCollectionViewState({
      status: 'ready',
      products: [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }],
      hasCarouselOverflow: true,
    });
    assert.equal(threeMobileOverflowView.showCarouselControls, true);
    assert.equal(threeMobileOverflowView.centerStaticGrid, false);
  });

  it('removes mock bestsellers fallback and externalizes placeholder testimonials on LandingPage', () => {
    const landingSrc = readSrc('pages/LandingPage.jsx');
    assert.equal(landingSrc.includes('bestsellersMock'), false);
    assert.equal(landingSrc.includes('Customer Favourites'), false);
    assert.equal(landingSrc.includes('The corners people keep coming back to.'), false);
    assert.match(landingSrc, /PLACEHOLDER_TESTIMONIALS/);

    assert.ok(Array.isArray(PLACEHOLDER_TESTIMONIALS));
    assert.ok(PLACEHOLDER_TESTIMONIALS.length >= 5);
    for (const item of PLACEHOLDER_TESTIMONIALS) {
      assert.ok(item.id && item.quote && item.name && item.location);
    }
  });

  it('centralizes transparent brand assets and migrates Navbar, SellerLayout, and Footer', () => {
    const brandIdentitySrc = readSrc('components/icons/BrandIdentity.jsx');
    const brandLogoSrc = readSrc('components/icons/BrandLogo.jsx');
    const wordmarkSrc = readSrc('components/icons/CompanyNameText.jsx');
    const navbarSrc = readSrc('components/Navbar.jsx');
    const sellerLayoutSrc = readSrc('components/seller/SellerLayout.jsx');
    const footerSrc = readSrc('components/Footer.jsx');

    assert.match(brandIdentitySrc, /\/brand\/coloured-corners-house\.png/);
    assert.match(brandIdentitySrc, /\/brand\/coloured-corners-wordmark\.png/);
    assert.match(brandIdentitySrc, /tone === 'on-dark'/);
    assert.match(brandIdentitySrc, /#FFF9EE/);

    assert.equal(brandLogoSrc.includes('data:image/png;base64'), false);
    assert.equal(wordmarkSrc.includes('data:image/png;base64'), false);

    assert.match(navbarSrc, /<BrandIdentity/);
    assert.match(sellerLayoutSrc, /<BrandIdentity/);
    assert.equal(sellerLayoutSrc.includes('Coloured Corners'), false);
    assert.match(footerSrc, /<BrandIdentity/);
    assert.equal(footerSrc.includes('/Logo.svg'), false);

    assert.ok(fs.existsSync(path.resolve(__dirname, '../public/brand/coloured-corners-house.png')));
    assert.ok(fs.existsSync(path.resolve(__dirname, '../public/brand/coloured-corners-wordmark.png')));
  });
});
