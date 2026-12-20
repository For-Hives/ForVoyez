'use client'
import { RadioGroup } from '@headlessui/react'
import { ArrowUpRightIcon, CheckIcon } from '@heroicons/react/20/solid'
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { listPlans } from '@/app/actions/app/plans'
import { SkeletonLoaderPricing } from '@/components/Skeletons/SkeletonLoaderPricing'
import { slug, track } from '@/helpers/analytics'
import { safePlanDescription } from '@/helpers/planDescription'
import {
	formatSaving,
	getAnnualSaving,
	getEnterpriseFeatures,
	getMaxAnnualSaving,
	getPlanFeatures,
} from '@/helpers/planFeatures'
import { sortPlans } from '@/helpers/sortPlans'

const frequencies = [
	{ priceSuffix: '/month', value: 'monthly', label: 'Monthly' },
	{
		priceSuffix: '/year',
		value: 'annually',
		label: 'Annually',
	},
]

export function PricingComponent() {
	const [plans, setPlans] = useState([])

	const [frequency, setFrequency] = useState(frequencies[0])
	const [isAnnually, setIsAnnually] = useState(false)

	useEffect(() => {
		// when the frequency change, and it's 'annually', then, swap the flag to true
		if (frequency.value === 'annually') {
			setIsAnnually(true)
		} else {
			setIsAnnually(false)
		}
	}, [frequency])

	useEffect(() => {
		listPlans()
			.then(plans => {
				const sortedPlans = sortPlans(plans)
				setPlans(sortedPlans)
			})
			.catch(error => {
				console.error('Error fetching usage data:', error)
				// the visitor is left with the placeholders
				track('pricing-plans-error', { location: 'landing' })
			})
	}, [])

	// one event per actual change, whether it came from a click or the keyboard
	function changeFrequency(option, via) {
		setFrequency(option)
		track('pricing-cycle-toggle', { cycle: option.value, location: 'landing', via })
	}

	// derived from the plans' credits and prices, see planFeatures
	const maxAnnualSaving = getMaxAnnualSaving(plans)

	return (
		<div className="bg-white py-24 sm:py-32">
			<div className="mx-auto max-w-7xl px-6 lg:px-8">
				<div className="mx-auto max-w-4xl text-center" data-testid="pricing-section" id="pricing">
					<h2 className="text-forvoyez_orange-500 text-base leading-7 font-semibold">Pricing</h2>
					<p className="mt-2 text-4xl font-bold tracking-tight text-slate-900 sm:text-5xl">
						Choose credits for your WordPress images
					</p>
				</div>
				<p className="mx-auto mt-6 max-w-2xl text-center text-lg leading-8 text-slate-600">
					The plugin is free to install. Choose a ForVoyez plan for image generation: one credit covers the alt text,
					title, and caption for one successfully processed image.
				</p>
				<div className="mt-16 flex justify-center">
					<RadioGroup
						className="grid grid-cols-2 gap-x-1 rounded-full p-1 text-center text-xs leading-5 font-semibold ring-1 ring-slate-200 ring-inset"
						onChange={option => changeFrequency(option, 'toggle')}
						value={frequency}
					>
						<RadioGroup.Label className="sr-only">Payment frequency</RadioGroup.Label>
						{frequencies.map(option => (
							<RadioGroup.Option
								className={({ checked }) =>
									classNames(
										checked ? 'bg-forvoyez_orange-500 text-white' : 'text-slate-500',
										'relative cursor-pointer rounded-full px-2.5 py-1 transition-none'
									)
								}
								data-testid={`frequency-${option.value}`}
								key={option.value}
								value={option}
							>
								<div className={'transition-none'}>
									<span className={'transition-none'}>{option.label}</span>
									{option.value === 'annually' && maxAnnualSaving !== null ? (
										<div
											className={
												'border-forvoyez_orange-500 text-forvoyez_orange-500 absolute -top-7 -right-20 block rounded-full border bg-white/80 p-1 px-2.5 text-xs backdrop-blur-[2px] transition-none'
											}
											data-testid="annual-saving-badge"
										>
											Up&nbsp;to&nbsp;{formatSaving(maxAnnualSaving)}
											&nbsp;cheaper
										</div>
									) : null}
								</div>
							</RadioGroup.Option>
						))}
					</RadioGroup>
				</div>
				<div className="isolate mx-auto mt-10 grid max-w-md grid-cols-1 gap-8 lg:mx-0 lg:max-w-none lg:grid-cols-3">
					{plans.length <= 0
						? ['first-plan', 'second-plan'].map(placeholderId => <SkeletonLoaderPricing key={placeholderId} />)
						: // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Preserve the existing branch order and behavior during the tooling migration.
							plans.map(tier => {
								if (!isAnnually && tier.billingCycle === 'year') return null
								if (isAnnually && tier.billingCycle === 'month') return null
								if (!tier.billingCycle) return null

								const annualSaving = getAnnualSaving(tier, plans)

								return (
									<div
										className={classNames(
											tier.mostPopular ? 'ring-forvoyez_orange-500 ring-2' : 'ring-1 ring-slate-200',
											'rounded-3xl p-8 xl:p-10'
										)}
										data-testid={`plan-${tier.billingCycle}`}
										key={tier.id}
									>
										<div className="flex items-center justify-between gap-x-4">
											<h3
												className={classNames(
													tier.mostPopular ? 'text-forvoyez_orange-500' : 'text-slate-900',
													'text-lg leading-8 font-semibold'
												)}
												id={tier.id}
											>
												{tier.name}
											</h3>
											{tier.mostPopular ? (
												<p className="bg-forvoyez_orange-500/10 text-forvoyez_orange-500 rounded-full px-2.5 py-1 text-xs leading-5 font-semibold">
													Most popular
												</p>
											) : null}
										</div>
										<p
											className="mt-4 text-sm leading-6 text-slate-600"
											dangerouslySetInnerHTML={{ __html: safePlanDescription(tier.description) }}
										/>
										<p className="mt-6 flex items-baseline gap-x-1">
											<span className="text-4xl font-bold tracking-tight text-slate-900">
												{(tier.price / 100).toFixed(2).replace('.', ',')}€
											</span>
											<span className="text-sm leading-6 font-semibold text-slate-600">{frequency.priceSuffix}</span>
										</p>
										<p className={''}>Billed {isAnnually ? 'annually' : 'monthly'}</p>
										<Link
											aria-describedby={tier.id}
											className={classNames(
												tier.mostPopular
													? 'bg-forvoyez_orange-500 text-white shadow-xs hover:bg-[#e05d45]'
													: 'text-forvoyez_orange-500 ring-forvoyez_orange-500/20 ring-1 ring-inset hover:ring-[#e05d45]/30',
												'focus-visible:outline-forvoyez_orange-500 mt-6 block rounded-md px-3 py-2 text-center text-sm leading-6 font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2'
											)}
											data-fv-event="pricing-plan-click"
											data-fv-event-cycle={frequency.value}
											data-fv-event-location="landing"
											data-fv-event-plan={slug(tier.name)}
											data-testid={`plan-button-${tier.id}`}
											href="/app/plans"
										>
											{tier.buttonText}
										</Link>
										<div className={'mt-2 flex items-center'}>
											{/* biome-ignore lint/style/noNestedTernary: Preserve the existing conditional behavior during the tooling migration. */}
											{annualSaving === null ? null : isAnnually ? (
												<span className="text-xs text-slate-500">
													<span className={'font-bold'}>{formatSaving(annualSaving)} cheaper</span> than monthly
												</span>
											) : (
												<button
													type="submit"
													className={'group m-0 flex gap-1 p-0'}
													data-testid="get-more-tokens"
													onClick={() => changeFrequency(frequencies[1], 'pay-annually')}
												>
													<span className="text-xs text-slate-500 underline group-hover:text-slate-700">
														Pay annually: <span className={'font-bold'}>{formatSaving(annualSaving)} cheaper</span>
													</span>
													<div className={'flex h-full items-center'}>
														<ArrowUpRightIcon className={'h-3 w-3 text-slate-600'} />
													</div>
												</button>
											)}
										</div>
										<ul className="mt-8 space-y-3 text-sm leading-6 text-slate-600 xl:mt-10">
											{getPlanFeatures(tier, plans).map(feature => (
												<li className="flex gap-x-3" key={feature}>
													<CheckIcon aria-hidden="true" className="text-forvoyez_orange-500 h-6 w-5 flex-none" />
													{feature}
												</li>
											))}
										</ul>
									</div>
								)
							})}
					<div
						className={classNames('ring-1 ring-slate-200', 'rounded-3xl p-8 xl:p-10')}
						data-testid="plan-custom"
						key="custom"
					>
						<div className="flex items-center justify-between gap-x-4">
							<h3 className={classNames('text-slate-900', 'text-lg leading-8 font-semibold')} id="custom">
								Entreprise
							</h3>
						</div>
						<p className="mt-4 text-sm leading-6 text-slate-600">
							Have a large media library or manage several WordPress websites? Talk to us about your image volume.
						</p>
						<p className="mt-6 flex items-baseline gap-x-1">
							<span className="text-4xl font-bold tracking-tight text-slate-900">Custom</span>
							<span className="text-sm leading-6 font-semibold text-slate-600">{frequency.priceSuffix}</span>
						</p>
						<p className={''}>Billed {isAnnually ? 'annually' : 'monthly'}</p>
						<Link
							aria-describedby="custom"
							className={classNames(
								'text-forvoyez_orange-500 ring-forvoyez_orange-500/20 ring-1 ring-inset hover:ring-[#e05d45]/30',
								'focus-visible:outline-forvoyez_orange-500 mt-6 block rounded-md px-3 py-2 text-center text-sm leading-6 font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2'
							)}
							data-fv-event="pricing-contact-click"
							data-fv-event-location="landing"
							data-testid="contact-us"
							href="/contact"
						>
							Contact Us
						</Link>

						<ul className="mt-8 space-y-3 text-sm leading-6 text-slate-600 xl:mt-10">
							{getEnterpriseFeatures(plans).map(feature => (
								<li className="flex gap-x-3" key={feature}>
									<CheckIcon aria-hidden="true" className="text-forvoyez_orange-500 h-6 w-5 flex-none" />
									{feature}
								</li>
							))}
						</ul>
					</div>
				</div>
				<p className={'mt-4 w-full text-right text-slate-600'}>
					(*) One credit covers one successfully processed image, whether generated with the WordPress plugin or another
					ForVoyez tool.
				</p>
			</div>
		</div>
	)
}

function classNames(...classes) {
	return classes.filter(Boolean).join(' ')
}
